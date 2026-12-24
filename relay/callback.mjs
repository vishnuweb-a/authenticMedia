// Indiplex callback receiver (Seller Aggregator API V02.1, p.22-24). Runs on the
// VPS behind Caddy, so the access token (the JWT key) never leaves this server.
// No state and no payment decisions.
//
// Forwarding to KKChat is OFF unless INDIPLEX_FORWARD_ENABLED=true. Turn it on
// only once the notification format and the authorization to share every
// merchant notification with KKChat are both confirmed.
//
// Registration: verify the JWT, answer with its OTP.
// Notification: the PDF documents NO payload, so no field of it is read or
// trusted. If one of our own order references appears anywhere in it, the app is
// asked to verify that order against the status API.
import { createHmac, timingSafeEqual } from 'node:crypto'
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

const log = (event, meta = {}) => console.log(JSON.stringify({ event, ...meta }))

/**
 * HS256 only (the algorithm in the p.23 sample header); `exp` is enforced when
 * present. The key is the access_token string as UTF-8. Returns the payload or null.
 */
export function verifyJwt(token, key, now = Date.now()) {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [head, body, signature] = parts
  const expected = createHmac('sha256', key).update(`${head}.${body}`).digest()
  const given = Buffer.from(signature, 'base64url')
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  if (parseJson(Buffer.from(head, 'base64url').toString('utf8'))?.alg !== 'HS256') return null
  const payload = parseJson(Buffer.from(body, 'base64url').toString('utf8'))
  if (payload === null) return null
  if (payload.exp !== undefined && !(typeof payload.exp === 'number' && payload.exp * 1000 > now)) return null
  return payload
}

/** Why this notification must not leave the server, or null if it may. */
function forwardBlocker(raw, payload, secrets) {
  if (payload === null) return 'unsigned'
  if (!TOKEN_ONLY_RE.test(raw)) return 'unsigned_fields'
  let sensitive = false
  const claims = JSON.stringify(payload, (key, value) => {
    if (SENSITIVE_KEY_RE.test(key)) sensitive = true
    return value
  })
  return sensitive || secrets.some((secret) => claims.includes(secret)) ? 'sensitive' : null
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size <= MAX_BODY) chunks.push(chunk)
  }
  return size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8')
}

export function createCallbackServer({
  accessToken,
  cronSecret,
  appUrl,
  forwardEnabled = false,
  forwardTimeoutMs = 5_000,
  fetchImpl = fetch,
}) {
  let forwarding = 0

  // shortcut: one attempt, no queue; a notification KKChat misses is gone. Add a
  // durable outbox if KKChat cannot recover by querying the status itself.
  /** Never rejects. Logs the outcome only: no body, no response. */
  async function forward(raw, contentType = 'application/json') {
    if (forwarding >= MAX_FORWARDS_IN_FLIGHT) return log('indiplex.forward', { outcome: 'dropped' })
    forwarding += 1
    const started = Date.now()
    const done = (outcome, meta) => log('indiplex.forward', { outcome, ...meta, ms: Date.now() - started })
    try {
      const response = await fetchImpl(FORWARD_URL, {
        method: 'POST',
        headers: { 'Content-Type': contentType },
        body: raw,
        redirect: 'error',
        signal: AbortSignal.timeout(forwardTimeoutMs),
      })
      await response.body?.cancel()
      done(response.ok ? 'sent' : 'rejected', { status: response.status })
    } catch (error) {
      done('failed', { reason: error?.name === 'TimeoutError' ? 'timeout' : 'network' })
    } finally {
      forwarding -= 1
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

  const inFlight = new Map()
  const perRef = new Map()
  let windowStart = 0
  let total = 0

  /** Concurrent duplicates share one check. null = over the limit, nothing was asked. */
  function checkOnce(ref) {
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
    const check = verifyOrder(ref).finally(() => inFlight.delete(ref))
    inFlight.set(ref, check)
    return check
  }

  async function handle(req, res) {
    const reply = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(body === undefined ? '' : JSON.stringify(body))
    }
    if (req.method !== 'POST' || req.url !== CALLBACK_PATH) return reply(404)
    const raw = await readBody(req)
    if (raw === null) return reply(413)

    const body = parseJson(raw)
    let searched = raw
    let payload = null
    if (typeof body?.token === 'string') {
      payload = verifyJwt(body.token, accessToken)
      if (payload === null) {
        log('indiplex.callback.bad_token')
        return reply(401)
      }
      // p.24: echo the OTP, not re-encoded.
      if (typeof payload.OTP === 'string' && payload.OTP !== '') {
        log('indiplex.callback.verification')
        return reply(200, { status: true, message: 'success', OTP: payload.OTP })
      }
      searched = `${raw} ${JSON.stringify(payload)}`
    }

    const refs = [...new Set(searched.match(REF_RE))].slice(0, MAX_REFS)
    const blocker = forwardBlocker(raw, payload, [accessToken, cronSecret])
    log('indiplex.callback.notification', {
      fields: fieldNames(body),
      signedFields: fieldNames(payload),
      json: body !== null,
      refs: refs.length,
      forward: blocker ?? (forwardEnabled ? 'attempted' : 'disabled'),
    })
    // Not awaited: KKChat never delays or changes the answer to Indiplex.
    if (forwardEnabled && blocker === null) void forward(raw, req.headers['content-type'])
    // Indiplex's acknowledgement rule is undocumented: never 200 what we did not check.
    if (refs.length === 0) return reply(422)
    const checked = await Promise.all(refs.map(checkOnce))
    if (checked.includes(null)) return reply(429)
    return reply(checked.every(Boolean) ? 200 : 502)
  }

  return createServer((req, res) => {
    handle(req, res).catch(() => {
      log('indiplex.callback.error')
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { INDIPLEX_ACCESS_TOKEN, INDIPLEX_CRON_SECRET, INDIPLEX_APP_URL, INDIPLEX_CALLBACK_PORT } = process.env
  const forwardEnabled = process.env.INDIPLEX_FORWARD_ENABLED === 'true'
  if (!INDIPLEX_ACCESS_TOKEN || !INDIPLEX_CRON_SECRET) {
    console.error('INDIPLEX_ACCESS_TOKEN and INDIPLEX_CRON_SECRET are required')
    process.exit(1)
  }
  createCallbackServer({
    accessToken: INDIPLEX_ACCESS_TOKEN,
    cronSecret: INDIPLEX_CRON_SECRET,
    appUrl: INDIPLEX_APP_URL || 'https://authenticmedia.fun',
    forwardEnabled,
  }).listen(Number(INDIPLEX_CALLBACK_PORT || 8787), '127.0.0.1')
}
