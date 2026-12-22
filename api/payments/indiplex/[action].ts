import { randomUUID } from 'node:crypto'

import { clientIp, hashToken, isRateLimited, isTrustedMutation, readSessionToken, requireSession } from '../../_lib/auth.js'
import { findSessionUser } from '../../_lib/auth-store.js'
import { hasContact, normaliseContact } from '../../_lib/contact.js'
import { getServiceClient } from '../../_lib/db.js'
import { header, noStore, safeEqual, type ApiRequest, type ApiResponse } from '../../_lib/http.js'
import { isIndiplexCheckoutOpen, isIndiplexPrivateTestOpen } from '../../_lib/indiplex-checkout.js'
import { loadIndiplexConfig, type IndiplexConfig } from '../../_lib/indiplex-config.js'
import {
  attachIndiplexOrder,
  findIndiplexOrder,
  findPendingIndiplexRefs,
  findUnresolvedIndiplexOrder,
  settleIndiplexRow,
} from '../../_lib/indiplex-db.js'
import { settleIndiplexOrder, type IndiplexSettleResult } from '../../_lib/indiplex-settle.js'
import { buildUpiLink, generateIndiplexRef, registerIntent } from '../../_lib/indiplex.js'
import { logEvent } from '../../_lib/log.js'

/**
 * /api/payments/indiplex/{create,test,status,reconcile} — one function for all four.
 *
 * GET  create    → { available, testMode, desktopQr }
 * POST create    → catalogue-priced order + one UPI intent → { upiLink, … }.
 *                  The body carries slugs, guest token and contact; never an amount.
 * GET  status    → re-verifies a pending order, then reports the stored status.
 * GET/POST test  → private Re 1 live test (testers only, 404 otherwise).
 * ANY  reconcile → the sweep, for the VPS timer (INDIPLEX_CRON_SECRET).
 *                  ?ref= checks that one order (relay/callback.mjs).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG_RE = /^[a-z0-9-]{1,80}$/
const MAX_SERVICES = 25

// Phone-friendly and self-contained. POSTs JSON so the ordinary CSRF guard applies.
const TEST_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Private payment test</title>
<style>body{font:18px/1.6 system-ui,sans-serif;max-width:30rem;margin:2rem auto;padding:0 1rem}button{font:inherit;padding:.6rem 1rem}a{display:block;margin:.75rem 0}</style></head>
<body><main><h1>Private payment test</h1><p>Creates one real Re 1 order. Press only when you are ready to pay it.</p>
<button type="button">Create Re 1 payment</button><div role="status"></div></main>
<script>
const button = document.querySelector('button'), out = document.querySelector('[role=status]')
const link = (href, text) => { const a = document.createElement('a'); a.href = href; a.textContent = text; out.append(a) }
button.onclick = async () => {
  button.disabled = true
  out.textContent = 'Creating...'
  try {
    const res = await fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error)
    out.textContent = data.orderRef + ': Re ' + data.amount
    link(data.upiLink, 'Pay with a UPI app')
    link('/api/payments/indiplex/status?ref=' + data.orderRef + '&t=' + data.accessToken, 'Check status')
  } catch (error) {
    out.textContent = 'Not created: ' + error.message
    button.disabled = false
  }
}
</script></body></html>`

const SWEEP_MIN_AGE_MS = 2 * 60 * 1000
const SWEEP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const SWEEP_PAGE = 10
const SWEEP_PARALLEL = 5
const SWEEP_PERIOD_MS = 5 * 60 * 1000

function config(): IndiplexConfig | null {
  try {
    return loadIndiplexConfig()
  } catch {
    return null
  }
}

function single(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? ''
}

function parseBody(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return {}
    }
  }
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

function parseSlugs(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SERVICES) return null
  if (!value.every((s): s is string => typeof s === 'string' && SLUG_RE.test(s))) return null
  return [...new Set(value)]
}

async function create(req: ApiRequest, res: ApiResponse): Promise<void> {
  const privateTest = single(req.query?.['action']) === 'test'
  const gate = privateTest ? isIndiplexPrivateTestOpen : isIndiplexCheckoutOpen
  const loaded = (await gate(req)) ? config() : null
  const cfg = loaded?.enabled ? loaded : null

  if (req.method === 'GET' && privateTest && cfg !== null) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    )
    res.status(200).send(TEST_PAGE)
    return
  }
  if (req.method === 'GET' && !privateTest) {
    res.status(200).json({
      available: cfg !== null,
      testMode: cfg?.env !== 'production',
      desktopQr: cfg !== null && process.env['INDIPLEX_DESKTOP_QR_ENABLED'] === 'true',
    })
    return
  }
  // An outsider gets 404 for any method on the test route, never 405.
  if (req.method !== 'POST' && !(privateTest && cfg === null)) {
    res.setHeader('Allow', 'GET, POST')
    res.status(405).json({ error: 'method_not_allowed' })
    return
  }
  // One answer for "flag off", "not a tester" and "misconfigured".
  if (cfg === null) {
    res.status(404).json({ error: 'not_found' })
    return
  }
  if (!isTrustedMutation(req)) {
    res.status(403).json({ error: 'forbidden' })
    return
  }
  if (!(await requireSession(req, res))) return

  // The test takes nothing from the body: no basket, no contact, no amount.
  const body = privateTest ? {} : parseBody(req.body)
  const slugs = privateTest ? [] : parseSlugs(body['serviceSlugs'])
  const sentToken = typeof body['guestToken'] === 'string' ? body['guestToken'].trim() : ''
  const guestToken = privateTest ? randomUUID() : sentToken
  if (slugs === null || !UUID_RE.test(guestToken)) {
    res.status(400).json({ error: 'invalid_request' })
    return
  }
  const contact = normaliseContact(body['contact'])
  if (!privateTest && !hasContact(contact)) {
    res.status(400).json({ error: 'contact_required' })
    return
  }

  const refuse = (code: number, error: string, event: string, meta: Record<string, string | undefined> = {}) => {
    logEvent(event, meta)
    res.status(code).json({ error })
  }

  let appUserId: string | null = null
  try {
    if (await isRateLimited(`indiplex:create:${clientIp(req)}`, 20, 15 * 60)) {
      return refuse(429, 'rate_limited', 'indiplex.checkout.rate_limited')
    }
    // Live only: never open a second charge while an earlier one may still succeed.
    if (cfg.env === 'production') {
      const session = readSessionToken(req)
      const user = session === null ? null : await findSessionUser(hashToken(session))
      appUserId = user !== null && UUID_RE.test(user.id) ? user.id : null
      const earlier = await findUnresolvedIndiplexOrder(guestToken, appUserId, cfg.env)
      if (earlier !== null) {
        const { outcome } = await settleIndiplexOrder(cfg, earlier.reference)
        if (outcome === 'pending' || outcome === 'unknown_order') {
          return refuse(409, 'payment_unresolved', 'indiplex.checkout.blocked_unresolved', { orderRef: earlier.reference })
        }
      }
    }
  } catch {
    return refuse(502, 'order_failed', 'indiplex.checkout.precheck_failed')
  }

  const supabase = getServiceClient()
  if (!privateTest) {
    // The RPC would silently price only the matching services; refuse a partial basket.
    const { data: active, error: lookupError } = await supabase
      .from('services')
      .select('slug')
      .in('slug', slugs)
      .eq('is_active', true)
    if (lookupError || !Array.isArray(active)) {
      return refuse(502, 'order_failed', 'indiplex.checkout.lookup_failed', { code: lookupError?.code })
    }
    if (active.length !== slugs.length) {
      res.status(400).json({ error: 'invalid_services' })
      return
    }
  }

  const orderRef = generateIndiplexRef()
  const { data, error } = privateTest
    ? await supabase.rpc('create_indiplex_test_order', { p_order_ref: orderRef, p_app_user_id: appUserId })
    : await supabase.rpc('create_indiplex_order', {
        p_service_slugs: slugs,
        p_order_ref: orderRef,
        p_guest_token: guestToken,
        p_gateway_environment: cfg.env,
        p_contact_name: `${contact.firstName} ${contact.lastName}`.trim() || null,
        p_contact_email: contact.email || null,
        p_contact_phone: contact.phone || null,
        p_app_user_id: appUserId,
      })
  // Covers a pending ISGPay order too, and a concurrent second tab.
  if (error?.code === 'IG409') {
    return refuse(409, 'payment_unresolved', 'indiplex.checkout.blocked_unresolved_atomic', { orderRef })
  }
  const row = (Array.isArray(data) ? data[0] : data) as { total_inr?: unknown; access_token?: unknown } | null
  if (error || typeof row?.total_inr !== 'number' || typeof row.access_token !== 'string') {
    return refuse(502, 'order_failed', 'indiplex.checkout.order_failed', { orderRef, code: error?.code })
  }

  // The order row exists BEFORE Indiplex hears of it, and the intent is sent once.
  const amountPaise = row.total_inr * 100
  const result = await registerIntent(cfg, orderRef, amountPaise)
  let failure = result.kind === 'registered' ? null : result.reason
  if (result.kind === 'registered') {
    try {
      if (!(await attachIndiplexOrder(orderRef, result.intent.gatewayOrderId))) failure = 'attach_refused'
    } catch {
      failure = 'attach_failed'
    }
  }
  if (failure !== null || result.kind !== 'registered') {
    // No link reached the shopper, so this order can never be paid.
    try {
      await settleIndiplexRow(orderRef, 'failed', null, cfg.env)
    } catch {
      logEvent('indiplex.checkout.mark_failed_failed', { orderRef })
    }
    return refuse(502, 'order_failed', 'indiplex.checkout.no_intent', { orderRef, reason: failure ?? 'unknown' })
  }

  logEvent('indiplex.checkout.initiated', { orderRef, env: cfg.env, amountPaise, services: slugs.length })
  res.status(200).json({
    orderRef,
    accessToken: row.access_token,
    amount: row.total_inr,
    payeeName: result.intent.payeeName,
    upiLink: buildUpiLink(result.intent, orderRef, amountPaise),
    expiresInSeconds: cfg.expiryMinutes * 60,
    testMode: cfg.env !== 'production',
  })
}

async function status(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'method_not_allowed' })
    return
  }
  const ref = single(req.query?.['ref'])
  const token = single(req.query?.['t'])
  let order
  try {
    order = ref && token ? await findIndiplexOrder(ref) : null
  } catch {
    res.status(503).json({ error: 'unavailable' })
    return
  }
  if (!order || !safeEqual(order.accessToken, token)) {
    res.status(404).json({ error: 'not_found' })
    return
  }

  // Verification ignores the checkout flags: switching them off strands nothing.
  let result: IndiplexSettleResult | null = null
  const cfg = config()
  if (cfg !== null) {
    try {
      // One gateway query per order per 4s, however many tabs poll. The sweep and callback are not throttled.
      if (!(await isRateLimited(`indiplex:status:${ref}`, 1, 4))) result = await settleIndiplexOrder(cfg, ref)
    } catch {
      // Report the stored status, unverified.
    }
  }

  const current = result?.status ?? order.status
  res.status(200).json({
    orderRef: order.reference,
    status: current,
    amountInr: order.totalInr,
    currency: 'INR',
    createdAt: order.createdAt,
    settled: ['paid', 'failed', 'cancelled', 'delivered', 'requires_review'].includes(current),
    testMode: order.environment !== 'production',
  })
}

async function reconcile(req: ApiRequest, res: ApiResponse): Promise<void> {
  const secret = process.env['INDIPLEX_CRON_SECRET']?.trim()
  const provided = header(req, 'authorization')?.replace(/^Bearer\s+/i, '').trim() ?? ''
  if (!secret || !provided || !safeEqual(secret, provided)) {
    res.status(404).json({ error: 'not_found' })
    return
  }
  if (process.env['INDIPLEX_RECONCILE_DISABLED'] === 'true') {
    res.status(200).json({ enabled: false })
    return
  }

  let cfg: IndiplexConfig
  let refs: readonly string[]
  try {
    cfg = loadIndiplexConfig()
    const turn = Math.floor(Date.now() / SWEEP_PERIOD_MS)
    const only = single(req.query?.['ref'])
    refs = only
      ? [only]
      : await findPendingIndiplexRefs(cfg.env, SWEEP_MIN_AGE_MS, SWEEP_MAX_AGE_MS, SWEEP_PAGE, turn)
  } catch {
    res.status(503).json({ error: 'unavailable' })
    return
  }

  const outcomes: Record<string, number> = {}
  let scanned = 0
  let throttled = false
  for (let i = 0; i < refs.length && !throttled; i += SWEEP_PARALLEL) {
    const results = await Promise.all(
      refs.slice(i, i + SWEEP_PARALLEL).map((ref) =>
        settleIndiplexOrder(cfg, ref).catch((): IndiplexSettleResult => ({ outcome: 'pending', status: null })),
      ),
    )
    for (const { outcome, reason } of results) {
      scanned += 1
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1
      if (reason === 'http_429') throttled = true
    }
  }

  logEvent('indiplex.reconcile.swept', { env: cfg.env, scanned, throttled, ...outcomes })
  res.status(200).json({ enabled: true, env: cfg.env, scanned, outcomes })
}

const ACTIONS: Readonly<Record<string, (req: ApiRequest, res: ApiResponse) => Promise<void>>> = {
  create,
  test: create,
  status,
  reconcile,
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  noStore(res)
  const name = single(req.query?.['action'])
  const action = Object.prototype.hasOwnProperty.call(ACTIONS, name) ? ACTIONS[name] : undefined
  if (!action) {
    res.status(404).json({ error: 'not_found' })
    return
  }
  await action(req, res)
}
