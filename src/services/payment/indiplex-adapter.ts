import { getGuestToken } from '@/lib/supabase'
import { err, ok } from '@/services/result'
import type { ServiceResult } from '@/services/result'
import { SIGNED_OUT, type OrderPaymentState, type OrderStatusResult } from './airpay-adapter'

/**
 * The Indiplex frontend seam (UPI intent). Holds no credential and performs no
 * cryptography: the server prices the basket, creates the order, registers the
 * intent and returns a finished upi:// link. Opening that link proves nothing;
 * only fetchIndiplexOrderStatus says what happened.
 */

/** Indiplex order references (server-generated): IPX + 24 upper-case chars. */
export const INDIPLEX_REF_RE = /^IPX[0-9A-Z]{8}[0-9A-F]{16}$/

export interface IndiplexAvailability {
  readonly available: boolean
  /** Anything but an explicit `false` is treated as a test. */
  readonly testMode: boolean
  /** Whether a desktop QR code may be shown (server flag, default off). */
  readonly desktopQr: boolean
}

export interface IndiplexHandoff {
  readonly orderRef: string
  readonly accessToken: string
  readonly amount: number
  readonly payeeName: string
  readonly upiLink: string
  readonly expiresInSeconds: number
  readonly testMode: boolean
}

export interface CreateIndiplexPaymentInput {
  readonly serviceSlugs: readonly string[]
  readonly contact: {
    readonly firstName?: string
    readonly lastName?: string
    readonly email?: string
    readonly phone?: string
  }
}

const UNAVAILABLE = 'UPI payment is unavailable right now. Please try again shortly.'
const UNRESOLVED =
  'We are still confirming your earlier payment attempt. Please wait a few minutes before paying again, so you are not charged twice.'
const NOT_AVAILABLE: IndiplexAvailability = { available: false, testMode: true, desktopQr: false }

/** A device that can open a upi:// link in an installed app. */
export function canOpenUpiApps(userAgent: string = navigator.userAgent): boolean {
  return /Android|iPhone|iPad|iPod/i.test(userAgent)
}

export async function fetchIndiplexAvailability(): Promise<IndiplexAvailability> {
  try {
    const response = await fetch('/api/payments/indiplex/create', { headers: { Accept: 'application/json' } })
    if (!response.ok) return NOT_AVAILABLE
    const data = (await response.json()) as { available?: unknown; testMode?: unknown; desktopQr?: unknown }
    return data.available === true
      ? { available: true, testMode: data.testMode !== false, desktopQr: data.desktopQr === true }
      : NOT_AVAILABLE
  } catch {
    return NOT_AVAILABLE
  }
}

/** The link must be a INR UPI payment for exactly this order and amount. */
function isExpectedLink(link: string, orderRef: string, amount: number): boolean {
  if (!link.startsWith('upi://pay?')) return false
  const params = new URLSearchParams(link.slice('upi://pay?'.length))
  const is = (key: string, value: string) => params.getAll(key).length === 1 && params.get(key) === value
  return is('tr', orderRef) && is('am', amount.toFixed(2)) && is('cu', 'INR') && params.getAll('pa').length === 1
}

/** Creates the order and intent server-side. No amount is sent. */
export async function createIndiplexPayment(
  input: CreateIndiplexPaymentInput,
): Promise<ServiceResult<IndiplexHandoff>> {
  try {
    const response = await fetch('/api/payments/indiplex/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceSlugs: input.serviceSlugs,
        guestToken: getGuestToken(),
        contact: input.contact,
      }),
    })
    if (response.status === 409) return err<IndiplexHandoff>('payment_unresolved', UNRESOLVED)
    if (response.status === 401) return err<IndiplexHandoff>('unauthenticated', SIGNED_OUT)
    if (!response.ok) return err<IndiplexHandoff>('create_failed', UNAVAILABLE)

    const data = (await response.json()) as Partial<Record<keyof IndiplexHandoff, unknown>>
    if (
      typeof data.orderRef !== 'string' ||
      !INDIPLEX_REF_RE.test(data.orderRef) ||
      typeof data.accessToken !== 'string' ||
      typeof data.amount !== 'number' ||
      typeof data.payeeName !== 'string' ||
      typeof data.upiLink !== 'string' ||
      !isExpectedLink(data.upiLink, data.orderRef, data.amount) ||
      typeof data.expiresInSeconds !== 'number'
    ) {
      return err<IndiplexHandoff>('create_failed', UNAVAILABLE)
    }

    return ok<IndiplexHandoff>({
      orderRef: data.orderRef,
      accessToken: data.accessToken,
      amount: data.amount,
      payeeName: data.payeeName,
      upiLink: data.upiLink,
      expiresInSeconds: data.expiresInSeconds,
      testMode: data.testMode !== false,
    })
  } catch {
    return err<IndiplexHandoff>('offline', UNAVAILABLE)
  }
}

/** Asks the server, which verifies with Indiplex and settles. Decides nothing. */
export async function fetchIndiplexOrderStatus(
  orderRef: string,
  accessToken: string,
): Promise<OrderStatusResult | null> {
  const query = new URLSearchParams({ ref: orderRef, t: accessToken })
  const response = await fetch(`/api/payments/indiplex/status?${query.toString()}`)
  if (response.status === 404) return { orderRef, state: 'not-found', amount: 0, settled: true, testMode: true }
  if (!response.ok) return null

  const data = (await response.json()) as {
    status?: string
    amountInr?: number
    settled?: boolean
    testMode?: boolean
  }
  const state: OrderPaymentState =
    data.status === 'paid'
      ? 'paid'
      : data.status === 'failed' || data.status === 'cancelled'
        ? 'failed'
        : data.status === 'requires_review'
          ? 'requires-review'
          : 'checking'

  return {
    orderRef,
    state,
    amount: typeof data.amountInr === 'number' ? data.amountInr : 0,
    settled: Boolean(data.settled),
    testMode: data.testMode !== false,
  }
}
