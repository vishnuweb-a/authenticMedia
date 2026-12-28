import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CALLBACK_PATH, createCallbackServer, FORWARD_URL, verifyJwt } from './callback.mjs'

const KEY = 'mock_access_token_0123456789abcd'
const REF = 'IPX00000001AAAABBBBCCCCDDDD'

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function jwt(payload, { key = KEY, alg = 'HS256' } = {}) {
  const data = `${b64({ alg, typ: 'JWT' })}.${b64(payload)}`
  return `${data}.${createHmac('sha256', key).update(data).digest('base64url')}`
}

describe('verifyJwt', () => {
  it('accepts a correctly signed HS256 token', () => {
    expect(verifyJwt(jwt({ OTP: 'OTP1' }), KEY)).toEqual({ OTP: 'OTP1' })
  })

  it.each([
    ['another key', jwt({ OTP: 'OTP1' }, { key: 'other' })],
    ['alg none', `${b64({ alg: 'none' })}.${b64({ OTP: 'OTP1' })}.`],
    ['another alg in the header', jwt({ OTP: 'OTP1' }, { alg: 'HS512' })],
    ['a swapped payload', jwt({ OTP: 'OTP1' }).replace(/\.[^.]+\./, `.${b64({ OTP: 'OTP2' })}.`)],
    ['an expired token', jwt({ OTP: 'OTP1', exp: 1 })],
    ['garbage', 'not-a-jwt'],
  ])('rejects %s', (_name, token) => {
    expect(verifyJwt(token, KEY)).toBeNull()
  })
})

describe('callback server', () => {
  const app = { calls: [], ok: true, enabled: true }
  let server
  let origin

  beforeAll(async () => {
    server = createCallbackServer({
      accessToken: KEY,
      cronSecret: 'mock_cron',
      appUrl: 'https://app.invalid',
      fetchImpl: async (url, init) => {
        app.calls.push({ url, auth: init.headers.Authorization })
        if (!app.ok) throw new Error('down')
        return Response.json({ enabled: app.enabled })
      },
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${server.address().port}`
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => {
    server.close()
    vi.restoreAllMocks()
  })
  beforeEach(() => {
    Object.assign(app, { calls: [], ok: true, enabled: true })
    console.log.mockClear()
  })

  const post = (body, path = CALLBACK_PATH, method = 'POST') =>
    fetch(`${origin}${path}`, { method, body: method === 'GET' ? undefined : body })

  it('answers registration with the OTP and calls nothing', async () => {
    const res = await post(JSON.stringify({ token: jwt({ OTP: 'OTP828347532845' }) }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: true, message: 'success', OTP: 'OTP828347532845' })
    expect(app.calls).toEqual([])
  })

  it('refuses a forged registration token', async () => {
    const res = await post(JSON.stringify({ token: jwt({ OTP: 'OTP1' }, { key: 'forged' }) }))
    expect(res.status).toBe(401)
    expect(await res.text()).toBe('')
  })

  it.each([
    ['any JSON field', JSON.stringify({ whatever: { nested: REF }, txnStatus: 'SUCCESS' })],
    ['a signed payload', JSON.stringify({ token: jwt({ whatever: REF }) })],
    ['a non-JSON body', `a=1&whatever=${REF}`],
  ])('asks the app to verify a reference found in %s, and only that', async (_name, body) => {
    expect((await post(body)).status).toBe(200)
    expect(app.calls).toEqual([
      { url: `https://app.invalid/api/payments/indiplex/reconcile?ref=${REF}`, auth: 'Bearer mock_cron' },
    ])
  })

  it('does not acknowledge what was not checked', async () => {
    expect((await post(JSON.stringify({ txnStatus: 'SUCCESS' }))).status).toBe(422)
    app.enabled = false
    expect((await post(REF)).status).toBe(502)
    app.ok = false
    expect((await post(REF)).status).toBe(502)
  })

  it('logs field names, never values', async () => {
    await post(JSON.stringify({ payerVpa: 'someone@bank', orderRef: REF }))
    const logged = console.log.mock.calls.flat().join(' ')
    expect(logged).toContain('payerVpa,orderRef')
    expect(logged).not.toContain('someone@bank')
  })

  it('shares concurrent duplicate checks and rate limits repeats', async () => {
    let calls = 0
    let release
    const gate = new Promise((resolve) => (release = resolve))
    const limited = createCallbackServer({
      accessToken: KEY,
      cronSecret: 'mock_cron',
      appUrl: 'https://app.invalid',
      fetchImpl: async () => {
        calls += 1
        await gate
        return Response.json({ enabled: true })
      },
    })
    await new Promise((resolve) => limited.listen(0, '127.0.0.1', resolve))
    const send = (ref = REF) =>
      fetch(`http://127.0.0.1:${limited.address().port}${CALLBACK_PATH}`, { method: 'POST', body: ref })
    try {
      const both = [send(), send()]
      await new Promise((resolve) => setTimeout(resolve, 100))
      release()
      expect((await Promise.all(both)).map((r) => r.status)).toEqual([200, 200])
      expect(calls).toBe(1)

      for (let i = 0; i < 5; i += 1) expect((await send()).status).toBe(200)
      expect((await send()).status).toBe(429)
      expect(calls).toBe(6)

      // The total cap holds across different references.
      const other = (i) => `IPX${String(i).padStart(8, '0')}AAAABBBBCCCCDDDD`
      for (let i = 2; i < 56; i += 1) await send(other(i))
      expect((await send(other(99))).status).toBe(429)
      expect(calls).toBe(60)
    } finally {
      limited.close()
    }
  })

  it('refuses other paths, methods and oversized bodies', async () => {
    expect((await post('{}', `${CALLBACK_PATH}?a=1`)).status).toBe(404)
    expect((await post('{}', CALLBACK_PATH, 'GET')).status).toBe(404)
    expect((await post(`${REF} ${'x'.repeat(17 * 1024)}`)).status).toBe(413)
    expect(app.calls).toEqual([])
  })
})

describe('forwarding to KKChat', () => {
  const forwards = []
  let kkchat
  const servers = []

  async function start(options = {}) {
    const server = createCallbackServer({
      accessToken: KEY,
      cronSecret: 'mock_cron',
      appUrl: 'https://app.invalid',
      forwardEnabled: true,
      forwardTimeoutMs: 50,
      fetchImpl: async (url, init) => {
        if (url !== FORWARD_URL) return Response.json({ enabled: true })
        forwards.push(init)
        return kkchat(init)
      },
      ...options,
    })
    servers.push(server)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    return (body, headers = { 'Content-Type': 'application/json' }) =>
      fetch(`http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`, { method: 'POST', headers, body })
  }

  const logged = () => console.log.mock.calls.map(([line]) => JSON.parse(line))
  const forwardLog = () => vi.waitFor(() => {
    const entry = logged().find((line) => line.event === 'indiplex.forward')
    expect(entry).toBeDefined()
    return entry
  })
  const signed = (claims) => JSON.stringify({ token: jwt(claims) })
  const NOTIFICATION = signed({ orderId: REF, txnStatus: 'SUCCESS', payerVpa: 'someone@bank' })

  beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => {
    servers.forEach((server) => server.close())
    vi.restoreAllMocks()
  })
  beforeEach(() => {
    forwards.length = 0
    kkchat = async () => new Response('success')
    console.log.mockClear()
  })

  it('posts the body byte for byte to the fixed URL, and logs no payment data', async () => {
    const post = await start()
    const body = ` ${NOTIFICATION}\n`
    expect((await post(body, { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer x' })).status).toBe(200)
    expect(await forwardLog()).toMatchObject({ outcome: 'sent', status: 200 })
    expect(FORWARD_URL).toBe('https://kkchat.in/callback/cpm/idpx/collection')
    expect(forwards).toHaveLength(1)
    expect(forwards[0]).toMatchObject({ method: 'POST', body, redirect: 'error' })
    expect(forwards[0].headers).toEqual({ 'Content-Type': 'application/json; charset=utf-8' })
    const lines = console.log.mock.calls.flat().join(' ')
    expect(lines).toContain(`"orderRefs":["${REF}"]`)
    for (const secret of ['someone@bank', KEY, 'mock_cron', JSON.parse(NOTIFICATION).token]) {
      expect(lines).not.toContain(secret)
    }
  })

  it('forwards a merchant notification without our reference, keeping the 422', async () => {
    const post = await start()
    expect((await post(signed({ orderId: 'OTHER1' }))).status).toBe(422)
    await forwardLog()
    expect(forwards).toHaveLength(1)
  })

  it('is off unless enabled', async () => {
    const post = await start({ forwardEnabled: undefined })
    expect((await post(NOTIFICATION)).status).toBe(200)
    expect(logged()).toContainEqual(expect.objectContaining({ forward: 'disabled' }))
    expect(forwards).toEqual([])
  })

  it.each([
    ['a registration OTP', signed({ OTP: 'OTP828347532845' }), 200],
    ['an OTP under another spelling', signed({ data: { otp: '123456' } }), 422],
    ['a credential field', signed({ list: [{ api_key: 'k' }] }), 422],
    ['our access token as a value', signed({ note: KEY }), 422],
    ['a forged token', JSON.stringify({ token: jwt({ orderId: REF }, { key: 'forged' }) }), 401],
    ['an expired token', signed({ orderId: REF, exp: 1 }), 401],
    ['an unsigned body', JSON.stringify({ orderId: REF, txnStatus: 'SUCCESS' }), 200],
    ['unsigned fields beside the token', JSON.stringify({ token: jwt({ orderId: REF }), password: 'p' }), 200],
    ['a duplicated token key', `{"token":"${jwt({ OTP: 'OTP1' })}","token":"${jwt({ orderId: REF })}"}`, 200],
    ['a non-JSON body', `orderId=${REF}`, 200],
  ])('never forwards %s', async (_name, body, status) => {
    const post = await start()
    expect((await post(body)).status).toBe(status)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(forwards).toEqual([])
  })

  it.each([
    ['a refused connection', async () => { throw new TypeError('fetch failed') }, { outcome: 'failed', reason: 'network' }],
    ['an error status', async () => new Response('no', { status: 503 }), { outcome: 'rejected', status: 503 }],
    ['a hang', (init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))), { outcome: 'failed', reason: 'timeout' }],
  ])('answers Indiplex as usual through %s', async (_name, behaviour, expected) => {
    kkchat = behaviour
    const post = await start()
    expect((await post(NOTIFICATION)).status).toBe(200)
    expect(await forwardLog()).toMatchObject(expected)
  })

  it('does not wait for KKChat and caps what is in flight', async () => {
    kkchat = () => new Promise(() => {})
    const post = await start()
    for (let i = 0; i < 11; i += 1) expect((await post(signed({ n: i }))).status).toBe(422)
    expect(forwards).toHaveLength(10)
    expect(await forwardLog()).toMatchObject({ event: 'indiplex.forward', outcome: 'dropped' })
  })
})

describe('diagnostic logging', () => {
  let server
  let origin

  beforeAll(async () => {
    server = createCallbackServer({
      accessToken: KEY,
      cronSecret: 'mock_cron',
      appUrl: 'https://app.invalid',
      forwardEnabled: true,
      fetchImpl: async (url) => (url === FORWARD_URL ? new Response('ok') : Response.json({ enabled: true })),
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${server.address().port}`
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => {
    server.close()
    vi.restoreAllMocks()
  })
  beforeEach(() => console.log.mockClear())

  const post = (body, { path = CALLBACK_PATH, type = 'application/json' } = {}) =>
    fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': type, Authorization: 'Bearer caller_credential' },
      body,
    })
  const lines = () => console.log.mock.calls.map(([line]) => JSON.parse(line))
  const line = (event) => lines().find((entry) => entry.event === event)
  const request = () => line('indiplex.callback.request')

  it('correlates one notification from request to KKChat reply', async () => {
    const body = JSON.stringify({ token: jwt({ orderId: REF, payerVpa: 'someone@bank', mobile: '9999999999' }) })
    expect((await post(body, { type: 'Application/JSON; charset=utf-8' })).status).toBe(200)
    await vi.waitFor(() => expect(line('indiplex.forward')).toBeDefined())
    expect(request()).toMatchObject({
      method: 'POST',
      path: CALLBACK_PATH,
      contentType: 'application/json',
      bytes: Buffer.byteLength(body),
      json: true,
      jwt: 'valid',
      orderRefs: [REF],
      forward: 'attempted',
      status: 200,
    })
    const { id, at } = request()
    expect(Date.parse(at)).not.toBeNaN()
    expect(line('indiplex.callback.notification').id).toBe(id)
    expect(line('indiplex.forward')).toMatchObject({ id, orderRefs: [REF], outcome: 'sent', status: 200 })
    expect(line('indiplex.forward').ms).toBeGreaterThanOrEqual(0)
    const logged = console.log.mock.calls.flat().join(' ')
    for (const secret of ['someone@bank', '9999999999', 'caller_credential', KEY, JSON.parse(body).token]) {
      expect(logged).not.toContain(secret)
    }
  })

  it.each([
    ['invalid_format', 'not-a-jwt'],
    ['invalid_format', jwt({ orderId: REF }, { alg: 'HS512' })],
    ['invalid_format', jwt({ exp: 'soon' })],
    ['signature_mismatch', jwt({ orderId: REF }, { key: 'forged' })],
    ['expired', jwt({ orderId: REF, exp: 1 })],
  ])('names a rejection as %s', async (reason, token) => {
    expect((await post(JSON.stringify({ token }))).status).toBe(401)
    expect(line('indiplex.callback.bad_token')).toMatchObject({ reason, id: request().id })
    expect(request()).toMatchObject({ jwt: 'invalid', reason, status: 401, forward: 'not_applicable' })
    expect(console.log.mock.calls.flat().join(' ')).not.toContain(token)
  })

  it('never logs a registration OTP', async () => {
    expect((await post(JSON.stringify({ token: jwt({ OTP: 'OTP828347532845' }) }))).status).toBe(200)
    expect(request()).toMatchObject({ jwt: 'valid', forward: 'not_applicable', status: 200 })
    expect(console.log.mock.calls.flat().join(' ')).not.toContain('OTP828347532845')
  })

  it('records unparseable, oversized and misrouted requests', async () => {
    expect((await post('a=1', { type: 'text/plain' })).status).toBe(422)
    expect(request()).toMatchObject({ contentType: 'text/plain', bytes: 3, json: false, jwt: 'none', status: 422 })
    console.log.mockClear()
    expect((await post('x'.repeat(17 * 1024), { type: 'no slash here' })).status).toBe(413)
    expect(request()).toMatchObject({ contentType: 'other', bytes: 17 * 1024, json: null, status: 413 })
    console.log.mockClear()
    expect((await post('{}', { path: `${CALLBACK_PATH}?token=abc` })).status).toBe(404)
    expect(request()).toMatchObject({ path: 'other', status: 404 })
  })

  it('accepts a reference that is not ours exactly as before', async () => {
    expect((await post(JSON.stringify({ token: jwt({ orderId: 'CLIENT-42/a b' }) }))).status).toBe(422)
    expect(request()).toMatchObject({ orderRefs: [], forward: 'attempted', status: 422 })
  })
})
