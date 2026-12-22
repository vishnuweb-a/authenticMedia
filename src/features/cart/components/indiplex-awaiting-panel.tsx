import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { formatInr } from '@/lib/format'
import { ROUTES } from '@/routes/paths'
import { canOpenUpiApps, type IndiplexHandoff } from '@/services'
import { useOrderStatus } from '../hooks/use-order-status'

const POLL_MS = 5_000
/** Keep checking a little after expiry: a payment made late may still be confirmed. */
const GRACE_SECONDS = 120

export interface IndiplexAwaitingPanelProps {
  readonly payment: IndiplexHandoff & { readonly expiresAt: number }
  /** Called when the server has an answer and the shopper moves on. */
  readonly onDone: () => void
}

/**
 * The shopper pays in a UPI app while this stays open and asks the server.
 * Opening an app, or scanning the code, proves nothing: only the server's
 * verified status moves this screen on.
 */
export function IndiplexAwaitingPanel({ payment, onDone }: IndiplexAwaitingPanelProps) {
  const { orderRef, accessToken, amount, payeeName, upiLink, expiresAt, testMode } = payment
  const secondsLeft = useSecondsUntil(expiresAt)
  const expired = secondsLeft === 0
  const onPhone = canOpenUpiApps()

  // Fixed at mount, so the poll is not restarted by the countdown.
  const [attempts] = useState(() => Math.ceil((Math.max(0, (expiresAt - Date.now()) / 1000) + GRACE_SECONDS) / (POLL_MS / 1000)))
  const { state } = useOrderStatus(orderRef, accessToken, { intervalMs: POLL_MS, maxAttempts: attempts })
  const navigate = useNavigate()

  useEffect(() => {
    if (state === 'checking' || state === 'unresolved') return
    const query = new URLSearchParams({ ref: orderRef, t: accessToken })
    onDone()
    navigate(`${ROUTES.orderSuccess}?${query.toString()}`)
  }, [state, orderRef, accessToken, onDone, navigate])

  return (
    <div className="flex flex-col items-center gap-4 py-6 text-center">
      {testMode && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-[13px] font-semibold text-amber-800">
          Test payment. Do not send real money.
        </p>
      )}

      <div className="flex flex-col gap-1">
        <p className="text-[24px] font-bold text-text">{formatInr(amount)}</p>
        <p className="text-[13px] text-text-muted">
          Paying to <span className="font-semibold text-text">{payeeName}</span>
        </p>
      </div>

      {expired ? (
        <p className="text-[14px] leading-relaxed text-text">
          This payment request has expired. If money left your account, do not pay again: contact us with
          the order reference below.
        </p>
      ) : (
        <>
          {onPhone ? (
            <>
              <a
                href={upiLink}
                className="inline-flex h-12 items-center justify-center rounded-pill bg-primary-mid px-6 text-[15px] font-semibold text-on-primary"
              >
                Pay with UPI app
              </a>
              <p className="text-[12.5px] leading-snug text-text-muted">
                Nothing opened? Make sure a UPI app is installed on this phone.
              </p>
            </>
          ) : (
            <UpiQr link={upiLink} amount={amount} payeeName={payeeName} />
          )}
          {/* Not a live region: it changes every second. */}
          <p className="text-[13px] text-text-muted">Expires in {clock(secondsLeft)}</p>
        </>
      )}

      <p role="status" aria-live="polite" className="flex items-center gap-2 text-[13px] text-text-muted">
        {state === 'unresolved' ? (
          'We have not received a confirmation. Your order stays open; do not pay again if money was debited.'
        ) : (
          <>
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            Waiting for payment confirmation
          </>
        )}
      </p>

      <p className="text-[12px] text-text-muted">
        Order reference <span className="font-mono break-all text-text">{orderRef}</span>
      </p>
    </div>
  )
}

/** The library is fetched only when a QR code is actually shown. */
function UpiQr({ link, amount, payeeName }: { link: string; amount: number; payeeName: string }) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void import('qrcode')
      .then((qr) => qr.toDataURL(link, { margin: 2, width: 440 }))
      .then((url) => {
        if (!cancelled) setSrc(url)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [link])

  if (failed) return <p className="text-[13px] text-red-700">We could not draw the QR code. Reload and try again.</p>
  if (!src) return <Loader2 aria-label="Preparing QR code" className="size-8 animate-spin text-text-muted" />

  return (
    <>
      <img
        src={src}
        width={220}
        height={220}
        alt={`UPI QR code to pay ${formatInr(amount)} to ${payeeName}`}
        className="rounded-xl bg-white"
      />
      <p className="text-[13px] text-text-muted">Scan with any UPI app on your phone.</p>
    </>
  )
}

function useSecondsUntil(time: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return Math.max(0, Math.ceil((time - now) / 1000))
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
