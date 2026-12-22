/**
 * Indiplex database access. Separate from db.ts so no existing query changes.
 *
 * Every function THROWS on a database error: "could not read" must never be
 * mistaken for "no such order" or "nothing pending".
 */
import { getServiceClient } from './db.js'
import type { IndiplexEnv } from './indiplex-config.js'

export interface IndiplexOrder {
  readonly reference: string
  readonly status: string
  readonly totalInr: number
  readonly accessToken: string
  readonly createdAt: string
  /** null = unreadable or unknown value: callers fail closed. */
  readonly environment: IndiplexEnv | null
  readonly gatewayOrderId: string | null
}

interface Row {
  reference: string
  status: string
  total_inr: number
  access_token: string
  created_at: string
  gateway_environment: string | null
  gateway_order_id: string | null
}

const COLUMNS = 'reference, status, total_inr, access_token, created_at, gateway_environment, gateway_order_id'

function toOrder(row: Row): IndiplexOrder {
  const env = row.gateway_environment
  return {
    reference: row.reference,
    status: row.status,
    totalInr: row.total_inr,
    accessToken: row.access_token,
    createdAt: row.created_at,
    environment: env === 'uat' || env === 'production' ? env : null,
    gatewayOrderId: row.gateway_order_id,
  }
}

export async function findIndiplexOrder(reference: string): Promise<IndiplexOrder | null> {
  const { data, error } = await getServiceClient()
    .from('orders')
    .select(COLUMNS)
    .eq('payment_method', 'indiplex')
    .eq('reference', reference)
    .maybeSingle<Row>()
  if (error) throw new Error('findIndiplexOrder failed')
  return data ? toOrder(data) : null
}

/** The oldest still-pending Indiplex order of this shopper (guest token or account). */
export async function findUnresolvedIndiplexOrder(
  guestToken: string,
  appUserId: string | null,
  env: IndiplexEnv,
): Promise<IndiplexOrder | null> {
  // Both values are validated UUIDs, safe inside the filter.
  const owner = appUserId === null ? `guest_token.eq.${guestToken}` : `guest_token.eq.${guestToken},app_user_id.eq.${appUserId}`
  const { data, error } = await getServiceClient()
    .from('orders')
    .select(COLUMNS)
    .eq('payment_method', 'indiplex')
    .or(owner)
    .eq('gateway_environment', env)
    .eq('status', 'pending_payment')
    .order('created_at', { ascending: true })
    .limit(1)
    .returns<Row[]>()
  if (error || !data) throw new Error('findUnresolvedIndiplexOrder failed')
  return data[0] ? toOrder(data[0]) : null
}

/**
 * One page of the sweep's pending orders. The page rotates with `turn`, so
 * abandoned orders cannot starve newer ones.
 */
export async function findPendingIndiplexRefs(
  env: IndiplexEnv,
  minAgeMs: number,
  maxAgeMs: number,
  pageSize: number,
  turn: number,
): Promise<readonly string[]> {
  const now = Date.now()
  const pending = () =>
    getServiceClient()
      .from('orders')
      .select('reference', { count: 'exact' })
      .eq('payment_method', 'indiplex')
      .eq('status', 'pending_payment')
      .eq('gateway_environment', env)
      .lte('created_at', new Date(now - minAgeMs).toISOString())
      .gte('created_at', new Date(now - maxAgeMs).toISOString())
      .order('created_at', { ascending: true })

  const head = await pending().range(0, 0)
  if (head.error) throw new Error('findPendingIndiplexRefs failed')
  const count = head.count ?? 0
  if (count === 0) return []

  const start = (turn % Math.ceil(count / pageSize)) * pageSize
  const { data, error } = await pending().range(start, start + pageSize - 1)
  if (error || !data) throw new Error('findPendingIndiplexRefs failed')
  return (data as { reference: string }[]).map((row) => row.reference)
}

/** false = the order was not pending, or already carries a different gateway id. */
export async function attachIndiplexOrder(reference: string, gatewayOrderId: string): Promise<boolean> {
  const { data, error } = await getServiceClient().rpc('attach_indiplex_order', {
    p_order_ref: reference,
    p_gateway_order_id: gatewayOrderId,
  })
  if (error) throw new Error(`attach_indiplex_order failed: ${error.code ?? 'unknown'}`)
  return data === true
}

export type IndiplexSettleTarget = 'succeeded' | 'failed' | 'requires_review'

/** The one Indiplex state-changing write. null = nothing was pending to change. */
export async function settleIndiplexRow(
  reference: string,
  target: IndiplexSettleTarget,
  transactionId: string | null,
  environment: IndiplexEnv,
): Promise<string | null> {
  const { data, error } = await getServiceClient().rpc('settle_indiplex_order', {
    p_order_ref: reference,
    p_payment_status: target,
    p_gateway_ref: transactionId,
    p_gateway_environment: environment,
  })
  if (error) throw new Error(`settle_indiplex_order failed: ${error.code ?? 'unknown'}`)
  return typeof data === 'string' ? data : null
}
