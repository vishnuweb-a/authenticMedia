import type { IndiplexConfig } from './indiplex-config.js'
import { findIndiplexOrder, settleIndiplexRow, type IndiplexOrder } from './indiplex-db.js'
import { evaluateStatus, INDIPLEX_REF_RE, queryIntentStatus, type RelayReply } from './indiplex.js'
import { logEvent } from './log.js'

/**
 * Indiplex settlement — the ONLY place a payment result changes an Indiplex
 * order. Status poll, sweep and the duplicate check all call this with nothing
 * but a reference; the answer comes from a fresh server-to-server status query,
 * checked against our own row. A callback only ever triggers this check.
 *
 * Fail closed in both directions: without proof an order is neither paid nor
 * failed.
 */

const TERMINAL = new Set(['paid', 'failed', 'cancelled', 'delivered', 'requires_review'])

export type IndiplexSettleOutcome = 'paid' | 'requires_review' | 'pending' | 'already_settled' | 'unknown_order'

export interface IndiplexSettleResult {
  readonly outcome: IndiplexSettleOutcome
  readonly status: string | null
  readonly reason?: string | undefined
}

export interface IndiplexSettleDeps {
  readonly findOrder?: (reference: string) => Promise<IndiplexOrder | null>
  readonly query?: (config: IndiplexConfig, gatewayOrderId: string) => Promise<RelayReply>
  readonly settleRow?: typeof settleIndiplexRow
}

export async function settleIndiplexOrder(
  config: IndiplexConfig,
  reference: string,
  deps: IndiplexSettleDeps = {},
): Promise<IndiplexSettleResult> {
  if (!INDIPLEX_REF_RE.test(reference)) return { outcome: 'unknown_order', status: null }

  const order = await (deps.findOrder ?? findIndiplexOrder)(reference)
  if (!order) return { outcome: 'unknown_order', status: null }
  if (TERMINAL.has(order.status)) return { outcome: 'already_settled', status: order.status }

  const pending = (reason: string): IndiplexSettleResult => ({ outcome: 'pending', status: order.status, reason })
  if (order.environment !== config.env) return pending('environment_mismatch')

  // Prefer the order id Indiplex returned.
  const gatewayOrderId = order.gatewayOrderId ?? reference
  const reply = await (deps.query ?? queryIntentStatus)(config, gatewayOrderId)
  if (reply.kind !== 'data') {
    logEvent('indiplex.settle.inconclusive', { orderRef: reference, reason: reply.reason })
    return pending(reply.reason)
  }

  const verdict = evaluateStatus(config, { gatewayOrderId, amountPaise: order.totalInr * 100 }, reply.data)
  if (verdict.outcome === 'pending') return pending(verdict.reason)

  const target = verdict.outcome === 'success' ? 'succeeded' : 'requires_review'
  const settled = await (deps.settleRow ?? settleIndiplexRow)(reference, target, verdict.transactionId, config.env)
  if (!settled) return { outcome: 'already_settled', status: null }

  // The database downgrades a reused bank transaction to requires_review.
  const stored = (await (deps.findOrder ?? findIndiplexOrder)(reference))?.status
  const outcome = stored === 'requires_review' || target === 'requires_review' ? 'requires_review' : 'paid'
  logEvent(`indiplex.settled.${outcome}`, { orderRef: reference })
  return { outcome, status: outcome, reason: verdict.outcome === 'mismatch' ? verdict.reason : undefined }
}
