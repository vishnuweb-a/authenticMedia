import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { CALLBACK_PATH, createCallbackServer, FORWARD_URL, STATUS_URL, UNSIGNED_SOURCE_IP, verifyJwt } from './callback.mjs'

const KEY = 'mock_access_token_0123456789abcd'
const REF = 'IPX00000001AAAABBBBCCCCDDDD'

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
function jwt(payload, { key = KEY, alg = 'HS256' } = {}) {
  const data = `${b64({ alg, typ: 'JWT' })}.${b64(payload)}`
  return `${data}.${createHmac('sha256', key).update(data).digest('base64url')}`
}

const NINE = [
  'orderId', 'amount', 'txnStatus', 'responseCode', 'rrn', 'npciTxnId',
  'yppReferenceNumber', 'sellerIdentifier', 'transactionTimestamp',
]
/** The status API's whole reply, payer fields included. */
const paid = (orderId, over = {}) => ({
  status: 'success',
  data: {
    status: 'SUCCESS',
    responseCode: '00',
    responseMessage: 'UPI intent status has been fetched successfully',
    amount: '1.00',
    txnStatus: 'SUCCESS',
    sellerIdentifier: 'SINDIMOCK0001',
    yppReferenceNumber: '26010100MOCK000001',
    npciTxnId: 'MOCKNPCI0001',
    rrn: '000000000001',
    payerVpa: 'someone@bank',
    payerName: 'MOCK PAYER',
    mode: 'UPI',
    orderId,
    rejectReason: '',
    payerAccType: 'SAVINGS',
    transactionTimestamp: '2026-01-01T00:12:35',
    ...over,
  },
})
/** What KKChat must receive for it. */
const flat = (orderId, over = {}) => ({
  orderId,
  amount: '1.00',
  txnStatus: 'SUCCESS',
  responseCode: '00',
  rrn: '000000000001',
  npciTxnId: 'MOCKNPCI0001',
  yppReferenceNumber: '26010100MOCK000001',
  sellerIdentifier: 'SINDIMOCK0001',
  transactionTimestamp: '2026-01-01T00:12:35',
  ...over,
})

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
      relayToken: 'mock_relay',
      forwardEnabled: true,
      forwardTimeoutMs: 50,
      fetchImpl: async (url, init) => {
        if (url === STATUS_URL) return Response.json(paid(JSON.parse(init.body).orderId))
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
  const NOTIFICATION = signed({ orderId: REF, amount: '1.00', txnStatus: 'SUCCESS', payerVpa: 'someone@bank' })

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

  it('posts a signed payment as flat JSON to the fixed URL, and logs no payer data', async () => {
    const post = await start()
    const body = ` ${NOTIFICATION}\n`
    expect((await post(body, { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer x' })).status).toBe(200)
    expect(await forwardLog()).toMatchObject({ outcome: 'sent', status: 200 })
    expect(FORWARD_URL).toBe('https://kkchat.in/callback/cpm/idpx/collection')
    expect(forwards).toHaveLength(1)
    expect(forwards[0]).toMatchObject({ method: 'POST', body: JSON.stringify(flat(REF)), redirect: 'error' })
    expect(forwards[0].headers).toEqual({ 'Content-Type': 'application/json' })
    const lines = console.log.mock.calls.flat().join(' ')
    expect(lines).toContain(`"orderRefs":["${REF}"]`)
    for (const secret of ['someone@bank', KEY, 'mock_cron', JSON.parse(NOTIFICATION).token]) {
      expect(lines).not.toContain(secret)
    }
  })

  it('forwards a signed external order once verified', async () => {
    const post = await start()
    expect((await post(signed({ orderId: 'OTHER1', amount: '1.00' }))).status).toBe(200)
    await forwardLog()
    expect(forwards.map((init) => JSON.parse(init.body))).toEqual([flat('OTHER1')])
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
    for (let i = 0; i < 11; i += 1) expect((await post(signed({ orderId: `OTHER${i}`, amount: '1.00' }))).status).toBe(200)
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
      relayToken: 'mock_relay',
      forwardEnabled: true,
      fetchImpl: async (url, init) => {
        if (url === STATUS_URL) return Response.json(paid(JSON.parse(init.body).orderId))
        return url === FORWARD_URL ? new Response('ok') : Response.json({ enabled: true })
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
    const body = JSON.stringify({ token: jwt({ orderId: REF, amount: '1.00', payerVpa: 'someone@bank', mobile: '9999999999' }) })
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

  it('never logs or queries a malformed reference', async () => {
    expect((await post(JSON.stringify({ token: jwt({ orderId: 'CLIENT-42/a b' }) }))).status).toBe(422)
    expect(request()).toMatchObject({ orderRefs: [], forward: 'rejected', reason: 'no_order_reference', status: 422 })
  })
})

// Mock status API and mock KKChat on real sockets. Field names are those of the
// first production notifications (2026-12-28); the values are made up.
describe('unsigned JSON notifications', () => {
  const RELAY_TOKEN = 'mock_relay_token_0123456789abcdef0123456789'
  const EXTERNAL = 'KK-ORDER-0001'
  const APP = 'https://app.invalid'
  const queries = []
  const received = []
  const reconciled = []
  let statusReply
  let kkchatReply
  let kkchatBody
  let mockOrigin
  let mock
  const servers = []

  const notice = (data = {}, top = {}) =>
    JSON.stringify({
      callback_type: 'MOCK_TYPE',
      transaction_data: {
        gatewayResponseStatus: 'SUCCESS',
        amount: '1.00',
        gatewayReferenceId: '000000000001',
        commissionGst: '0.00',
        payeeVPA: 'payee@bank',
        gatewayResponseCode: '00',
        payerVPA: 'someone@bank',
        type: 'MERCHANT_CREDITED_VIA_PAY',
        transactionTimestamp: '2026-01-01T00:12:35',
        gatewayTransactionId: 'MOCKNPCI0001',
        yppReferenceNumber: '26010100MOCK000001',
        payerName: 'MOCK PAYER',
        payerAccType: 'SAVINGS',
        commission: '0.00',
        merchantRequestId: REF,
        gatewayResponseMessage: 'Your transaction is successful',
        ...data,
      },
      timestamp: '2026-12-28T10:07:36',
      request_id: 'REQ-MOCK-1',
      ...top,
    })

  async function start(options = {}) {
    const server = createCallbackServer({
      accessToken: KEY,
      cronSecret: 'mock_cron',
      appUrl: APP,
      relayToken: RELAY_TOKEN,
      forwardEnabled: true,
      forwardTimeoutMs: 100,
      fetchImpl: (url, init) => {
        if (url === FORWARD_URL) return fetch(`${mockOrigin}/kkchat`, init)
        if (url === STATUS_URL) return fetch(`${mockOrigin}/status`, init)
        reconciled.push(url)
        return Promise.resolve(Response.json({ enabled: true }))
      },
      ...options,
    })
    servers.push(server)
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    return (body, headers = { 'X-Forwarded-For': UNSIGNED_SOURCE_IP }) =>
      fetch(`http://127.0.0.1:${server.address().port}${CALLBACK_PATH}`, { method: 'POST', body, headers })
  }

  const logged = () => console.log.mock.calls.map(([line]) => JSON.parse(line))
  const event = (name) => logged().find((line) => line.event === name)
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60))

  beforeAll(async () => {
    mock = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        if (req.url === '/status') {
          queries.push({ headers: req.headers, body: JSON.parse(body) })
          const [code, json] = statusReply(JSON.parse(body).orderId)
          return res.writeHead(code).end(JSON.stringify(json))
        }
        received.push({ headers: req.headers, body })
        if (kkchatReply !== 'hang') res.writeHead(kkchatReply).end(kkchatBody)
      })
    })
    await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
    mockOrigin = `http://127.0.0.1:${mock.address().port}`
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => {
    servers.forEach((server) => server.close())
    mock.closeAllConnections()
    mock.close()
    vi.restoreAllMocks()
  })
  beforeEach(() => {
    queries.length = 0
    received.length = 0
    reconciled.length = 0
    statusReply = (orderId) => [200, paid(orderId)]
    kkchatReply = 200
    kkchatBody = 'ok'
    console.log.mockClear()
  })

  it.each([
    ['an object', notice()],
    ['a JSON string', notice({}, { transaction_data: JSON.stringify({ orderId: REF, amount: 1 }) })],
    ['the PDF\'s snake_case', notice({ merchantRequestId: undefined, merchant_request_id: REF, gateway_response_status: 'SUCCESS', gateway_response_code: '00' })],
  ])('verifies transaction_data as %s and forwards the flat object', async (_name, body) => {
    const post = await start()
    expect((await post(body)).status).toBe(200)
    await settle()
    expect(queries).toHaveLength(1)
    expect(queries[0].body).toEqual({ orderId: REF })
    expect(queries[0].headers.authorization).toBe(`Bearer ${RELAY_TOKEN}`)
    expect(received).toHaveLength(1)
    // One parse gives the object: nine strings, no wrapper, not double-encoded.
    expect(received[0].body).toBe(JSON.stringify(flat(REF)))
    expect(Object.keys(JSON.parse(received[0].body))).toEqual(NINE)
    expect(received[0].headers['content-type']).toBe('application/json')
    // The Authentic Media settlement trigger is as before.
    expect(reconciled).toEqual([`${APP}/api/payments/indiplex/reconcile?ref=${REF}`])
    expect(event('indiplex.forward.verify')).toMatchObject({ result: 'verified', requestId: 'REQ-MOCK-1', orderRefs: [REF] })
    expect(event('indiplex.forward')).toMatchObject({
      outcome: 'sent',
      status: 200,
      url: FORWARD_URL,
      contentType: 'application/json',
      fields: NINE.join(','),
      transaction: flat(REF),
      response: 'ok',
    })
    expect(event('indiplex.callback.request')).toMatchObject({ format: 'json', forward: 'attempted', status: 200 })
    const lines = console.log.mock.calls.flat().join(' ')
    for (const secret of ['someone@bank', 'MOCK PAYER', 'payee@bank', RELAY_TOKEN, KEY]) expect(lines).not.toContain(secret)
  })

  it.each([
    ['no source address', {}],
    ['another address', { 'X-Forwarded-For': '203.0.113.9' }],
    ['a chain ending elsewhere', { 'X-Forwarded-For': `${UNSIGNED_SOURCE_IP}, 203.0.113.9` }],
    ['a chain starting elsewhere', { 'X-Forwarded-For': `203.0.113.9, ${UNSIGNED_SOURCE_IP}` }],
  ])('forwards nothing unsigned from %s, and still triggers settlement', async (_name, headers) => {
    expect(UNSIGNED_SOURCE_IP).toBe('13.202.47.244')
    const post = await start()
    expect((await post(notice(), headers)).status).toBe(200)
    await settle()
    expect(queries).toEqual([])
    expect(received).toEqual([])
    expect(reconciled).toHaveLength(1)
    expect(event('indiplex.callback.request')).toMatchObject({ forward: 'unknown_source' })
  })

  it('forwards an authorized external order that our app knows nothing about', async () => {
    const post = await start()
    const body = notice({ merchantRequestId: EXTERNAL })
    expect((await post(body)).status).toBe(200)
    await settle()
    expect(received.map((r) => JSON.parse(r.body))).toEqual([flat(EXTERNAL)])
    expect(reconciled).toEqual([])
    expect(event('indiplex.callback.request')).toMatchObject({ orderRefs: [EXTERNAL] })
  })

  it('forwards one transaction once, whether repeated, concurrent or also signed', async () => {
    const post = await start()
    await Promise.all([post(notice()), post(notice())])
    await settle()
    expect((await post(notice({}, { request_id: 'REQ-MOCK-2' }))).status).toBe(200)
    await post(JSON.stringify({ token: jwt({ orderId: REF, txnStatus: 'SUCCESS' }) }))
    await settle()
    expect(received).toHaveLength(1)
    expect(queries).toHaveLength(1)
  })

  it('sends the same bytes for a signed and an unsigned notification', async () => {
    const claims = JSON.parse(notice())
    for (const body of [notice(), JSON.stringify({ token: jwt(claims) })]) {
      const post = await start()
      expect((await post(body)).status).toBe(200)
      await settle()
    }
    expect(received.map((r) => r.body)).toEqual([JSON.stringify(flat(REF)), JSON.stringify(flat(REF))])
  })

  it('takes every value from the status API, not from the notification', async () => {
    statusReply = (orderId) => [200, paid(orderId, { amount: 1, transactionTimestamp: '2026-02-02T02:02:02' })]
    const post = await start()
    await post(notice({ transactionTimestamp: '1999-01-01T00:00:00', gatewayReferenceId: 'UNKNOWN' }))
    await settle()
    // A JSON number (p.21) still leaves as "1.00".
    expect(JSON.parse(received[0].body)).toEqual(flat(REF, { transactionTimestamp: '2026-02-02T02:02:02' }))
    // Unproven mapping: reported, not enforced.
    expect(event('indiplex.forward.verify').references).toEqual({ gatewayReferenceId: 'none', gatewayTransactionId: 'npciTxnId' })
  })

  it.each(NINE.filter((name) => !['txnStatus', 'responseCode'].includes(name)).flatMap((name) => [[name, undefined], [name, ''], [name, null]]))(
    'does not forward when the status reply has %s = %s, and names it',
    async (name, value) => {
      statusReply = (orderId) => [200, paid(orderId, { [name]: value })]
      const post = await start()
      expect((await post(notice())).status).toBe(502)
      await settle()
      expect(received).toEqual([])
      expect(event('indiplex.forward.verify')).toMatchObject({ result: 'status_incomplete', missing: [name] })
      // Settlement is asked for regardless.
      expect(reconciled).toHaveLength(1)
    },
  )

  it('never forwards a signed claim the status API does not confirm', async () => {
    statusReply = (orderId) => [200, paid(orderId, { txnStatus: 'PENDING' })]
    const post = await start()
    await post(JSON.stringify({ token: jwt({ orderId: REF, amount: '1.00', txnStatus: 'SUCCESS' }) }))
    await settle()
    expect(received).toEqual([])
    expect(event('indiplex.forward.verify')).toMatchObject({ result: 'not_success' })
  })

  it('logs a bounded, masked KKChat answer and still counts it as sent', async () => {
    kkchatBody = JSON.stringify({ message: 'order not found', phone: '12345', auth_token: 'abc', by: 'x@bank', call: 9876543210, key: 'k'.repeat(64), pad: 'z '.repeat(5000) })
    const post = await start()
    await post(notice())
    await vi.waitFor(() => expect(event('indiplex.forward')).toBeDefined())
    const { outcome, response } = event('indiplex.forward')
    expect(outcome).toBe('sent')
    expect(response).toContain('order not found')
    expect(response.length).toBeLessThanOrEqual(500)
    for (const hidden of ['12345', 'abc', 'x@bank', '9876543210', 'kkkk']) expect(response).not.toContain(hidden)
  })

  it.each([
    ['another amount', notice({ amount: '100.00' }), 'amount_mismatch'],
    ['a second, different amount', notice({ split: { amount: '9.00' } }), 'amount_mismatch'],
    ['no amount', notice({ amount: undefined }), 'amount_missing'],
    ['another seller', notice({ sellerIdentifier: 'SINDIOTHER' }), 'seller_mismatch'],
    ['another bank reference', notice({ rrn: '999999999999' }), 'bank_reference_mismatch'],
    ['another ypp reference', notice({ yppReferenceNumber: 'OTHER' }), 'bank_reference_mismatch'],
    ['another stated status', notice({ gatewayResponseStatus: 'FAILED' }), 'status_mismatch'],
    ['another response code', notice({ gatewayResponseCode: 'U30' }), 'status_mismatch'],
    ['no order reference', notice({ merchantRequestId: undefined }), 'no_order_reference'],
    ['two order references', notice({ orderId: EXTERNAL }), 'ambiguous_reference'],
  ])('rejects %s', async (_name, body, result) => {
    const post = await start()
    await post(body)
    await settle()
    expect(received).toEqual([])
    expect(event('indiplex.forward.verify')).toMatchObject({ result })
    expect(event('indiplex.callback.request')).toMatchObject({ forward: 'rejected', reason: result })
  })

  it.each([
    ['a pending payment', [200, paid(EXTERNAL, { txnStatus: 'PENDING' })], 'not_success'],
    ['an order Indiplex does not know', [200, paid(EXTERNAL, { status: 'ERROR', responseCode: '01' })], 'status_unavailable'],
    ['a status API error', [500, {}], 'status_unavailable'],
    ['an unreadable status reply', [200, 'nonsense'], 'status_unavailable'],
    ['a reply for another order', [200, paid('SOMEONE-ELSE')], 'order_mismatch'],
  ])('does not forward on %s', async (_name, reply, result) => {
    statusReply = () => reply
    const post = await start()
    const res = await post(notice({ merchantRequestId: EXTERNAL }))
    expect(res.status).toBe(result === 'order_mismatch' ? 422 : 502)
    await settle()
    expect(received).toEqual([])
    expect(event('indiplex.forward.verify')).toMatchObject({ result })
  })

  it.each([
    ['invalid JSON', `{"callback_type": "MOCK_TYPE", "transaction_data": "${REF}"`],
    ['an OTP challenge', notice({ OTP: 'OTP828347532845' })],
    ['an OTP inside an encoded string', notice({}, { transaction_data: JSON.stringify({ orderId: REF, otp: '1' }) })],
    ['a credential', notice({ api_key: 'k' })],
    ['our relay token', notice({ note: RELAY_TOKEN })],
    ['a missing top-level field', notice({}, { request_id: undefined })],
    ['a duplicate key', notice().replace('"amount":"1.00"', '"amount":"999.00","amount":"1.00"')],
    ['a duplicate key inside an encoded string', notice({}, { transaction_data: `{"orderId":"${REF}","amount":"9","amount":"1"}` })],
  ])('never queries or forwards %s', async (_name, body) => {
    const post = await start()
    await post(body)
    await settle()
    expect(queries).toEqual([])
    expect(received).toEqual([])
  })

  it.each([
    ['an HTTP failure', 503, { outcome: 'rejected', status: 503 }],
    ['a timeout', 'hang', { outcome: 'failed', reason: 'timeout' }],
  ])('logs %s from KKChat and lets a redelivery retry', async (_name, behaviour, expected) => {
    kkchatReply = behaviour
    const post = await start()
    expect((await post(notice())).status).toBe(200)
    await vi.waitFor(() => expect(event('indiplex.forward')).toMatchObject(expected))
    kkchatReply = 200
    await post(notice())
    await settle()
    expect(received).toHaveLength(2)
  })

  it('stops repeated status queries for one order', async () => {
    statusReply = () => [500, {}]
    const post = await start()
    const codes = []
    for (let i = 0; i < 8; i += 1) codes.push((await post(notice({ merchantRequestId: EXTERNAL }))).status)
    expect(queries).toHaveLength(6)
    expect(codes.slice(6)).toEqual([429, 429])
  })

  it.each([
    ['disabled', { forwardEnabled: false }],
    ['without a relay token', { relayToken: undefined }],
  ])('queries and forwards nothing when %s', async (_name, options) => {
    const post = await start(options)
    await post(notice())
    await settle()
    expect(queries).toEqual([])
    expect(received).toEqual([])
    expect(reconciled).toHaveLength(1)
  })
})
