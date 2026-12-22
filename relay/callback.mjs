// Indiplex callback receiver (Seller Aggregator API V02.1, p.22-24). Runs on the
// VPS behind Caddy, so the access token (the JWT key) never leaves this server.
// No state and no payment decisions; nothing is forwarded anywhere but our app.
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

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size <= MAX_BODY) chunks.push(chunk)
  }
  return size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8')
}

export function createCallbackServer({ accessToken, cronSecret, appUrl, fetchImpl = fetch }) {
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
    log('indiplex.callback.notification', {
      fields: fieldNames(body),
      signedFields: fieldNames(payload),
      json: body !== null,
      refs: refs.length,
    })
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
  if (!INDIPLEX_ACCESS_TOKEN || !INDIPLEX_CRON_SECRET) {
    console.error('INDIPLEX_ACCESS_TOKEN and INDIPLEX_CRON_SECRET are required')
    process.exit(1)
  }
  createCallbackServer({
    accessToken: INDIPLEX_ACCESS_TOKEN,
    cronSecret: INDIPLEX_CRON_SECRET,
    appUrl: INDIPLEX_APP_URL || 'https://authenticmedia.fun',
  }).listen(Number(INDIPLEX_CALLBACK_PORT || 8787), '127.0.0.1')
}
