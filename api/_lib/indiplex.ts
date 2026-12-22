/**
 * Indiplex client, through our relay: intent registration, status query,
 * verdict and UPI link. Source: Seller Aggregator API V02.1.
 *
 * Never logged: the relay token, VPA, payer fields or response bodies.
 */
import { randomBytes } from 'node:crypto'

import type { IndiplexConfig } from './indiplex-config.js'

export const INDIPLEX_REF_RE = /^IPX[0-9A-Z]{8}[0-9A-F]{16}$/

const TIMEOUT_MS = 7_000

export function generateIndiplexRef(now: number = Date.now()): string {
  const time = now.toString(36).toUpperCase().padStart(8, '0').slice(-8)
  return `IPX${time}${randomBytes(8).toString('hex').toUpperCase()}`
}

/** Strict: a positive INR string with at most 2 decimals, else null. */
export function toPaise(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value)
  if (!match) return null
  const paise = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return paise > 0 ? paise : null
}

export const formatAmount = (paise: number): string => (paise / 100).toFixed(2)

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

export type RelayReply =
  | { readonly kind: 'data'; readonly data: Json }
  | { readonly kind: 'inconclusive'; readonly reason: string }

/** One POST, no retry. Returns `data` only when the call itself succeeded (p.15). */
async function post(config: IndiplexConfig, path: string, body: Json, fetchImpl: typeof fetch): Promise<RelayReply> {
  let response: Response
  let json: unknown
  try {
    response = await fetchImpl(`${config.relayOrigin}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.relayToken.value}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return { kind: 'inconclusive', reason: `http_${response.status}` }
    json = await response.json()
  } catch {
    return { kind: 'inconclusive', reason: 'transport' }
  }
  if (!isObject(json) || json['status'] !== 'success' || !isObject(json['data'])) {
    return { kind: 'inconclusive', reason: 'unreadable' }
  }
  const data = json['data']
  if (data['status'] !== 'SUCCESS' || data['responseCode'] !== '00') return { kind: 'inconclusive', reason: 'query_error' }
  return { kind: 'data', data }
}

export interface UpiIntent {
  readonly gatewayOrderId: string
  readonly vpa: string
  readonly mcc: string
  readonly payeeName: string
}

export type IntentResult =
  | { readonly kind: 'registered'; readonly intent: UpiIntent }
  | { readonly kind: 'rejected'; readonly reason: string }

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const VPA_RE = /^[A-Za-z0-9._-]{2,128}@[A-Za-z0-9.-]{2,64}$/
const PAYEE_RE = /^[A-Za-z0-9 .&'()/,_-]{2,99}$/

/** Registers an intent. A registration is NOT a payment. Never re-send for one orderRef. */
export async function registerIntent(
  config: IndiplexConfig,
  orderRef: string,
  amountPaise: number,
  fetchImpl: typeof fetch = fetch,
): Promise<IntentResult> {
  const reply = await post(
    config,
    '/api/v1/seller/regupiintent',
    {
      orderId: orderRef,
      sellerIdentifier: config.sellerId,
      amount: formatAmount(amountPaise),
      expiryInMinutes: String(config.expiryMinutes),
      mode: 'UPI',
    },
    fetchImpl,
  )
  if (reply.kind !== 'data') return { kind: 'rejected', reason: reply.reason }

  const { data } = reply
  if (toPaise(data['amount']) !== amountPaise) return { kind: 'rejected', reason: 'amount_mismatch' }
  if (data['sellerIdentifier'] !== config.sellerId) return { kind: 'rejected', reason: 'seller_mismatch' }
  const info = isObject(data['sellerInfo']) ? data['sellerInfo'] : {}
  const gatewayOrderId = data['orderId']
  const { vpa, mcc, payeeName } = info
  if (
    typeof gatewayOrderId !== 'string' || !ID_RE.test(gatewayOrderId) ||
    typeof vpa !== 'string' || !VPA_RE.test(vpa) ||
    typeof mcc !== 'string' || !/^\d{4}$/.test(mcc) ||
    typeof payeeName !== 'string' || !PAYEE_RE.test(payeeName)
  ) {
    return { kind: 'rejected', reason: 'malformed_intent' }
  }
  return { kind: 'registered', intent: { gatewayOrderId, vpa, mcc, payeeName } }
}

/** p.6. `tr` is our own reference. */
export function buildUpiLink(intent: UpiIntent, orderRef: string, amountPaise: number): string {
  const vpa = encodeURIComponent(intent.vpa).replace('%40', '@')
  return (
    `upi://pay?pa=${vpa}&pn=${encodeURIComponent(intent.payeeName)}&mc=${intent.mcc}` +
    `&tr=${orderRef}&am=${formatAmount(amountPaise)}&cu=INR`
  )
}

export function queryIntentStatus(
  config: IndiplexConfig,
  gatewayOrderId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RelayReply> {
  return post(config, '/api/v1/seller/upiintentstatus', { orderId: gatewayOrderId }, fetchImpl)
}

export type Verdict =
  | { readonly outcome: 'success'; readonly transactionId: string }
  | { readonly outcome: 'mismatch'; readonly reason: string; readonly transactionId: string | null }
  | { readonly outcome: 'pending'; readonly reason: string }

/**
 * What a status reply says about the MONEY. Only txnStatus speaks about the
 * payment, and only "SUCCESS" is documented: everything else stays pending.
 */
export function evaluateStatus(
  config: IndiplexConfig,
  expected: { readonly gatewayOrderId: string; readonly amountPaise: number },
  data: Json,
): Verdict {
  if (data['txnStatus'] !== 'SUCCESS') return { outcome: 'pending', reason: 'not_success' }

  const transactionId = [data['npciTxnId'], data['rrn']].find(
    (v): v is string => typeof v === 'string' && ID_RE.test(v),
  )
  const amount = toPaise(data['amount'])
  const orderId = data['orderId']
  const seller = data['sellerIdentifier']
  if (amount === null || typeof orderId !== 'string' || typeof seller !== 'string') {
    return { outcome: 'pending', reason: 'unverifiable' }
  }
  const reason =
    orderId !== expected.gatewayOrderId ? 'order_mismatch'
    : seller !== config.sellerId ? 'seller_mismatch'
    : amount !== expected.amountPaise ? 'amount_mismatch'
    : null
  if (reason !== null) return { outcome: 'mismatch', reason, transactionId: transactionId ?? null }
  if (transactionId === undefined) return { outcome: 'pending', reason: 'unverifiable' }
  return { outcome: 'success', transactionId }
}
