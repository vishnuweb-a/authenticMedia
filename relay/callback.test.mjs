import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CALLBACK_PATH, createCallbackServer, verifyJwt } from './callback.mjs'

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
