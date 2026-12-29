// Indiplex callback receiver (Seller Aggregator API V02.1, p.22-24). Runs on the
// VPS behind Caddy, so the access token (the JWT key) never leaves this server.
// No payment decisions; the only state is what was already forwarded.
//
// Forwarding to KKChat is OFF unless INDIPLEX_FORWARD_ENABLED=true.
//
// Registration: verify the JWT, answer with its OTP.
// Notification: only a prompt to ask. Signed (JWT), or unsigned from Indiplex's
// address. Nothing in it is forwarded: KKChat gets a flat JSON object built from
// our own status query, and only if the notification agrees with that reply.
// Separately, if one of our order references appears anywhere, the app is asked
// to verify that order (unchanged; it decides settlement, not this file).
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

export const CALLBACK_PATH = '/callback/indiplex'
const MAX_BODY = 16 * 1024
const MAX_REFS = 3
// The route is public and each check costs an Indiplex status query.
const WINDOW_MS = 60_000
const MAX_CHECKS = 60
const MAX_CHECKS_PER_REF = 6
// Same shape as INDIPLEX_REF_RE in api/_lib/indiplex.ts.
const REF_RE = /(?<![0-9A-Za-z])IPX[0-9A-Z]{8}[0-9A-F]{16}(?![0-9A-Za-z])/g

// Fixed on purpose: no setting can redirect payer data elsewhere.
export const FORWARD_URL = 'https://kkchat.in/callback/cpm/idpx/collection'
const MAX_FORWARDS_IN_FLIGHT = 10
// Exactly what KKChat asked for, in its order. Names are the status reply's (p.13-15).
const FORWARD_FIELDS = [
  'orderId', 'amount', 'txnStatus', 'responseCode', 'rrn', 'npciTxnId',
  'yppReferenceNumber', 'sellerIdentifier', 'transactionTimestamp',
]
// api1.indiplex.co.in. Caddy overwrites any X-Forwarded-For a caller sends.
// shortcut: one fixed sender, an interim safeguard. If Indiplex moves, unsigned forwarding stops (settlement does not).
export const UNSIGNED_SOURCE_IP = '13.202.47.244'
// Our own relay (Caddy adds Basic auth and x-api-key). Fixed: the relay token goes nowhere else.
export const STATUS_URL = 'https://indiplex-relay.authenticmedia.fun/api/v1/seller/upiintentstatus'
const MAX_REMEMBERED = 10_000
const MAX_REPLY_READ = 2_048
const MAX_REPLY_LOGGED = 500
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const REQUEST_ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/
// The top-level fields of the notification Indiplex was observed to send.
const NOTIFICATION_KEYS = ['callback_type', 'transaction_data', 'timestamp', 'request_id']
const ORDER_KEYS = ['orderId', 'merchantRequestId', 'merchant_request_id']
// Verification results worth a redelivery; the rest will not change.
const RETRYABLE = new Set(['status_unavailable', 'status_incomplete', 'not_success', 'not_configured'])
// Exactly {"token":"..."}: nothing unsigned (or a duplicate key) can ride along.
const TOKEN_ONLY_RE = /^\s*\{\s*"token"\s*:\s*"[A-Za-z0-9_.=-]+"\s*\}\s*$/
const SENSITIVE_KEY_RE = /otp|passw|secret|token|credential|authori[sz]|api[-_]?key/i

const parseJson = (text) => {
  try {
    const value = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

// Field NAMES only: the values are payer details.
const fieldNames = (value) =>
  Object.keys(value ?? {}).filter((key) => /^[A-Za-z0-9_-]{1,40}$/.test(key)).slice(0, 30).join(',')

/** JSON.parse keeps the LAST duplicate key; KKChat's parser might keep the first. */
function hasDuplicateKey(text) {
  const open = []
  for (const [token, string, colon] of text.matchAll(/("(?:\\.|[^"\\])*")(\s*:)?|[{}[\]]/g)) {
    if (token === '{' || token === '[') open.push(new Set())
    else if (token === '}' || token === ']') open.pop()
    else if (colon) {
      const key = JSON.parse(string)
      if (open.at(-1).has(key)) return true
      open.at(-1).add(key)
    }
  }
  return false
}

/** Every [key, value] in a JSON text, including JSON held inside a string value. */
function inspect(text, pairs = []) {
  let duplicated = false
  JSON.parse(text, function (key, value) {
    if (!Array.isArray(this) && key !== '') pairs.push([key, value])
    if (typeof value === 'string' && /^\s*[{[]/.test(value)) {
      try {
        duplicated = inspect(value, pairs).duplicated || duplicated
      } catch {
        // Just a string.
      }
    }
    return value
  })
  return { pairs, duplicated: duplicated || hasDuplicateKey(text) }
}

/** The distinct values stated under any of these keys, at any depth. */
const stated = (pairs, ...keys) => [
  ...new Set(pairs.filter(([key, value]) => keys.includes(key) && value !== null && value !== '').map(([, value]) => String(value))),
]

// api/_lib/indiplex.ts's rule, also taking a JSON number (p.21 sample).
const toPaise = (value) => {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value))
  const paise = match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : 0
  return paise > 0 ? paise : null
}

/** What KKChat receives, and which of its fields the status reply did not state. */
function toTransaction(data) {
  const transaction = Object.fromEntries(FORWARD_FIELDS.map((name) => [name, data[name]]))
  const paise = toPaise(data.amount)
  transaction.amount = paise === null ? undefined : (paise / 100).toFixed(2)
  const missing = FORWARD_FIELDS.filter((name) => typeof transaction[name] !== 'string' || transaction[name].trim() === '')
  return { transaction, missing }
}

/**
 * Which status field each gateway reference equals. Logged, never enforced: the
 * PDF does not say that gatewayReferenceId is the rrn.
 */
const matchReferences = (pairs, data) =>
  Object.fromEntries(
    ['gatewayReferenceId', 'gatewayTransactionId'].map((key) => {
      const [value] = stated(pairs, key)
      if (value === undefined) return [key, 'absent']
      return [key, ['rrn', 'npciTxnId', 'yppReferenceNumber'].find((name) => data[name] === value) ?? 'none']
    }),
  )

/**
 * Why the notification disagrees with the status reply, or null. Names are the
 * PDF's (p.13-15, p.21) and the camelCase ones Indiplex was observed to send.
 */
function disagreement(pairs, ref, data, missing) {
  if (data.status !== 'SUCCESS' || data.responseCode !== '00') return 'status_unavailable'
  if (data.txnStatus !== 'SUCCESS') return 'not_success'
  if (missing.length > 0) return 'status_incomplete'
  if (data.orderId !== ref) return 'order_mismatch'
  const claims = [
    ['order_mismatch', data.orderId, ...ORDER_KEYS],
    ['seller_mismatch', data.sellerIdentifier, 'sellerIdentifier'],
    ['status_mismatch', 'SUCCESS', 'txnStatus', 'gatewayResponseStatus', 'gateway_response_status'],
    ['status_mismatch', '00', 'gatewayResponseCode', 'gateway_response_code'],
    ['bank_reference_mismatch', data.npciTxnId, 'npciTxnId'],
    ['bank_reference_mismatch', data.rrn, 'rrn'],
    ['bank_reference_mismatch', data.yppReferenceNumber, 'yppReferenceNumber', 'ypp_reference_number'],
  ]
  for (const [reason, actual, ...keys] of claims) {
    if (!stated(pairs, ...keys).every((value) => value === actual)) return reason
  }
  const amounts = stated(pairs, 'amount')
  if (amounts.length === 0) return 'amount_missing'
  return amounts.every((value) => toPaise(value) === toPaise(data.amount)) ? null : 'amount_mismatch'
}

/** Concurrent duplicates share one run. null = over the limit, nothing was asked. */
function limited(run) {
  const inFlight = new Map()
  const perRef = new Map()
  let windowStart = 0
  let total = 0
  return (ref) => {
    const running = inFlight.get(ref)
    if (running) return running
    if (Date.now() - windowStart >= WINDOW_MS) {
      windowStart = Date.now()
      total = 0
      perRef.clear()
    }
    const count = perRef.get(ref) ?? 0
    if (total >= MAX_CHECKS || count >= MAX_CHECKS_PER_REF) return null
    total += 1
    perRef.set(ref, count + 1)
    const result = run(ref).finally(() => inFlight.delete(ref))
    inFlight.set(ref, result)
    return result
  }
}

const log = (event, meta = {}) => console.log(JSON.stringify({ event, at: new Date().toISOString(), ...meta }))

// The header is the caller's text: log a plain media type or nothing of it.
const mediaType = (header) => {
  const type = header?.split(';')[0].trim().toLowerCase()
  if (!type) return 'none'
  return /^[a-z0-9.+-]{1,30}\/[a-z0-9.+-]{1,60}$/.test(type) ? type : 'other'
}

/** verifyJwt's checks, naming the one that failed. The reason is only ever logged. */
function checkJwt(token, key, now = Date.now()) {
  const parts = token.split('.')
  if (parts.length !== 3) return { reason: 'invalid_format' }
  const [head, body, signature] = parts
  const expected = createHmac('sha256', key).update(`${head}.${body}`).digest()
  const given = Buffer.from(signature, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { reason: 'signature_mismatch' }
  if (parseJson(Buffer.from(head, 'base64url').toString('utf8'))?.alg !== 'HS256') return { reason: 'invalid_format' }
  const text = Buffer.from(body, 'base64url').toString('utf8')
  const payload = parseJson(text)
  if (payload === null) return { reason: 'invalid_format' }
  if (payload.exp !== undefined && !(typeof payload.exp === 'number' && payload.exp * 1000 > now)) {
    return { reason: typeof payload.exp === 'number' ? 'expired' : 'invalid_format' }
  }
  return { payload, text }
}

/**
 * HS256 only (the algorithm in the p.23 sample header); `exp` is enforced when
 * present. The key is the access_token string as UTF-8. Returns the payload or null.
 */
export function verifyJwt(token, key, now) {
  return checkJwt(token, key, now).payload ?? null
}

/** Why this notification must not leave the server, or null if it may. */
function forwardBlocker(raw, body, payload, source, inspected, secrets) {
  if (payload === null && !NOTIFICATION_KEYS.every((key) => Object.hasOwn(body ?? {}, key))) return 'unsigned'
  if (payload === null && source !== UNSIGNED_SOURCE_IP) return 'unknown_source'
  if (payload !== null && !TOKEN_ONLY_RE.test(raw)) return 'unsigned_fields'
  if (inspected.duplicated) return 'duplicate_key'
  // The parsed form, so an escaped copy of a secret is still caught.
  const decoded = JSON.stringify(inspected.pairs)
  const sensitive = inspected.pairs.some(([key]) => SENSITIVE_KEY_RE.test(key))
  return sensitive || secrets.some((secret) => decoded.includes(secret)) ? 'sensitive' : null
}

const MASKS = [
  new RegExp(`("[^"]*(?:${SENSITIVE_KEY_RE.source}|payer|mobile|phone)[^"]*"\\s*:\\s*)("[^"]*"|[^,}\\s]+)`, 'gi'),
  /()[^\s"'<>:,=]+@[\w.-]+/g,
  /()(?<!\d)(?:\+?91[- ]?)?[6-9]\d{9}(?!\d)/g,
  /()[A-Za-z0-9_.+/=-]{40,}/g,
]

/** The start of KKChat's answer, masked. Never rejects: the HTTP status already decided the outcome. */
async function readReply(response) {
  let text = ''
  try {
    const decoder = new TextDecoder()
    for await (const chunk of response.body ?? []) {
      text += decoder.decode(chunk, { stream: true })
      if (text.length >= MAX_REPLY_READ) break
    }
  } catch {
    // Keep what arrived.
  }
  return MASKS.reduce((masked, re) => masked.replace(re, '$1<masked>'), text.slice(0, MAX_REPLY_READ)).slice(0, MAX_REPLY_LOGGED)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size <= MAX_BODY) chunks.push(chunk)
  }
  return { size, raw: size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8') }
}

export function createCallbackServer({
  accessToken,
  cronSecret,
  appUrl,
  relayToken,
  forwardEnabled = false,
  forwardTimeoutMs = 5_000,
  fetchImpl = fetch,
}) {
  let forwarding = 0
  // shortcut: in memory, so a restart forgets. Persist it if Indiplex redelivers across restarts.
  const sent = new Set()

  // shortcut: one attempt, no queue; a notification KKChat misses is gone. Add a
  // durable outbox if KKChat cannot recover by querying the status itself.
  /** Never rejects. The transaction holds no payer data, so it is logged as sent. */
  async function forward(transaction, trace) {
    const key = transaction.orderId
    const headers = { 'Content-Type': 'application/json' }
    const skip = sent.has(key) ? 'duplicate' : forwarding >= MAX_FORWARDS_IN_FLIGHT ? 'dropped' : null
    if (skip) return log('indiplex.forward', { ...trace, outcome: skip })
    sent.add(key)
    if (sent.size > MAX_REMEMBERED) sent.delete(sent.values().next().value)
    forwarding += 1
    const started = Date.now()
    const done = (outcome, meta) => {
      // Not delivered: a redelivery may try again.
      if (outcome !== 'sent') sent.delete(key)
      log('indiplex.forward', {
        ...trace,
        outcome,
        url: FORWARD_URL,
        contentType: headers['Content-Type'],
        fields: Object.keys(transaction).join(','),
        transaction,
        ms: Date.now() - started,
        ...meta,
      })
    }
    try {
      const response = await fetchImpl(FORWARD_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(transaction),
        redirect: 'error',
        signal: AbortSignal.timeout(forwardTimeoutMs),
      })
      const ms = Date.now() - started
      // 'sent' means HTTP accepted. Whether KKChat processed it is only in `response`.
      done(response.ok ? 'sent' : 'rejected', { status: response.status, ms, response: await readReply(response) })
    } catch (error) {
      done('failed', { reason: error?.name === 'TimeoutError' ? 'timeout' : 'network' })
    } finally {
      forwarding -= 1
    }
  }

  /** The status reply's data, or {} when there is none to rely on. */
  async function queryStatus(ref) {
    try {
      const response = await fetchImpl(STATUS_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${relayToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: ref }),
        redirect: 'error',
        signal: AbortSignal.timeout(7_000),
      })
      const json = response.ok ? await response.json() : null
      return json?.status === 'success' && json.data !== null && typeof json.data === 'object' ? json.data : {}
    } catch {
      return {}
    }
  }

  /** true only when the app says it ran the check. */
  async function verifyOrder(ref) {
    try {
      const response = await fetchImpl(`${appUrl}/api/payments/indiplex/reconcile?ref=${ref}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cronSecret}` },
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      })
      return response.ok && (await response.json()).enabled === true
    } catch {
      return false
    }
  }

  const checkOnce = limited(verifyOrder)
  // Its own budget: status queries for forwarding never use up settlement checks.
  const statusOnce = limited(queryStatus)

  /** `result` is 'verified', or why this notification is not forwarded. */
  async function verifyNotification(pairs, refs) {
    if (!relayToken) return { result: 'not_configured' }
    if (refs.length > 1) return { result: 'ambiguous_reference' }
    if (refs.length === 0 || !ID_RE.test(refs[0])) return { result: 'no_order_reference' }
    if (sent.has(refs[0])) return { result: 'duplicate' }
    const data = await statusOnce(refs[0])
    if (data === null) return { result: 'rate_limited' }
    const { transaction, missing } = toTransaction(data)
    const result = disagreement(pairs, refs[0], data, missing) ?? 'verified'
    return {
      result,
      transaction,
      evidence: {
        amount: transaction.amount,
        utr: data.rrn,
        missing: result === 'status_incomplete' ? missing : undefined,
        references: result === 'status_unavailable' ? undefined : matchReferences(pairs, data),
      },
    }
  }

  /** `seen` collects what the one summary line per request reports. Nothing reads it back. */
  async function handle(req, res, seen) {
    const reply = (code, body) => {
      log('indiplex.callback.request', { ...seen, status: code })
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(body === undefined ? '' : JSON.stringify(body))
    }
    if (req.method !== 'POST' || req.url !== CALLBACK_PATH) return reply(404)
    const { size, raw } = await readBody(req)
    seen.bytes = size
    if (raw === null) return reply(413)

    const body = parseJson(raw)
    seen.json = body !== null
    let searched = raw
    let payload = null
    let claims = null
    if (typeof body?.request_id === 'string' && REQUEST_ID_RE.test(body.request_id)) seen.requestId = body.request_id
    if (typeof body?.token === 'string') {
      const checked = checkJwt(body.token, accessToken)
      payload = checked.payload ?? null
      seen.jwt = payload === null ? 'invalid' : 'valid'
      if (payload === null) {
        seen.reason = checked.reason
        log('indiplex.callback.bad_token', { id: seen.id, reason: checked.reason })
        return reply(401)
      }
      // p.24: echo the OTP, not re-encoded.
      if (typeof payload.OTP === 'string' && payload.OTP !== '') {
        log('indiplex.callback.verification', { id: seen.id })
        return reply(200, { status: true, message: 'success', OTP: payload.OTP })
      }
      claims = checked.text
      searched = `${raw} ${JSON.stringify(payload)}`
    }

    seen.format = payload !== null ? 'jwt' : body !== null ? 'json' : 'other'
    const refs = [...new Set(searched.match(REF_RE))].slice(0, MAX_REFS)
    const inspected = body === null ? { pairs: [], duplicated: false } : inspect(claims ?? raw)
    const named = stated(inspected.pairs, ...ORDER_KEYS)
    // Another client's order has its own reference format; ours is the fallback.
    const candidates = named.length > 0 ? named : refs
    const blocker = forwardBlocker(raw, body, payload, req.headers['x-forwarded-for'], inspected, [accessToken, cronSecret, relayToken].filter(Boolean))
    seen.orderRefs = [...new Set([...refs, ...candidates.filter((ref) => ID_RE.test(ref))])].slice(0, MAX_REFS)
    seen.forward = blocker ?? (forwardEnabled ? 'verifying' : 'disabled')
    log('indiplex.callback.notification', {
      id: seen.id,
      requestId: seen.requestId,
      format: seen.format,
      fields: fieldNames(body),
      signedFields: fieldNames(payload),
      // Names at every depth: how the undocumented payload gets confirmed.
      allFields: fieldNames(Object.fromEntries(inspected.pairs)),
      json: body !== null,
      refs: refs.length,
      forward: seen.forward,
    })

    const trace = { id: seen.id, requestId: seen.requestId, orderRefs: seen.orderRefs }
    // Never awaited: KKChat never delays or changes the answer to Indiplex.
    let verification = null
    if (seen.forward === 'verifying') {
      const started = Date.now()
      verification = verifyNotification(inspected.pairs, candidates).then(({ result, transaction, evidence }) => {
        log('indiplex.forward.verify', { ...trace, result, ...evidence, ms: Date.now() - started })
        if (result === 'verified') {
          seen.forward = 'attempted'
          void forward(transaction, trace)
        } else {
          seen.forward = result === 'duplicate' ? 'duplicate' : 'rejected'
          seen.reason = result
        }
        return result
      })
    }

    const [checks, verdict] = await Promise.all([Promise.all(refs.map(checkOnce)), verification])
    if (checks.includes(null) || verdict === 'rate_limited') return reply(429)
    if (!checks.every(Boolean) || RETRYABLE.has(verdict)) return reply(502)
    // Indiplex's acknowledgement rule is undocumented: never 200 what nobody checked.
    return reply(refs.length > 0 || verdict === 'verified' || verdict === 'duplicate' ? 200 : 422)
  }

  return createServer((req, res) => {
    const seen = {
      id: randomUUID().slice(0, 8),
      method: req.method,
      path: req.url === CALLBACK_PATH ? CALLBACK_PATH : 'other',
      contentType: mediaType(req.headers['content-type']),
      bytes: null,
      json: null,
      jwt: 'none',
      orderRefs: [],
      forward: 'not_applicable',
    }
    handle(req, res, seen).catch(() => {
      log('indiplex.callback.error', { ...seen, status: 500 })
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { INDIPLEX_ACCESS_TOKEN, INDIPLEX_CRON_SECRET, INDIPLEX_APP_URL, INDIPLEX_CALLBACK_PORT, INDIPLEX_RELAY_TOKEN } = process.env
  const forwardEnabled = process.env.INDIPLEX_FORWARD_ENABLED === 'true'
  if (!INDIPLEX_ACCESS_TOKEN || !INDIPLEX_CRON_SECRET) {
    console.error('INDIPLEX_ACCESS_TOKEN and INDIPLEX_CRON_SECRET are required')
    process.exit(1)
  }
  // Not fatal: settlement checks must keep running.
  if (forwardEnabled && !INDIPLEX_RELAY_TOKEN) console.error('INDIPLEX_RELAY_TOKEN is missing: nothing will be forwarded')
  createCallbackServer({
    accessToken: INDIPLEX_ACCESS_TOKEN,
    cronSecret: INDIPLEX_CRON_SECRET,
    appUrl: INDIPLEX_APP_URL || 'https://authenticmedia.fun',
    relayToken: INDIPLEX_RELAY_TOKEN,
    forwardEnabled,
  }).listen(Number(INDIPLEX_CALLBACK_PORT || 8787), '127.0.0.1')
}
