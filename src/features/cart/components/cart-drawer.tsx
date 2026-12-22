import { ArrowLeft, X } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'

import type { AuthRouteState } from '@/features/auth'
import { ROUTES } from '@/routes/paths'
import { useAuth, useCart } from '@/stores'
import { CartEmptyState } from './cart-empty-state'
import { CheckoutContactFields } from './checkout-contact-fields'
import { CheckoutMerchantChoice } from './checkout-merchant-choice'
import { CartLineItem } from './cart-line-item'
import { CartError, CartLoading } from './cart-status'
import { CartSummary } from './cart-summary'
import { PriceSummary, StepFooter } from './cart-totals'
import { CheckoutAwaitingPanel } from './checkout-awaiting-panel'
import { CheckoutSignInPrompt } from './checkout-sign-in-prompt'
import { IndiplexAwaitingPanel } from './indiplex-awaiting-panel'
import { SellerDetails } from './seller-details'
import { useCheckout } from '../hooks/use-checkout'
import { useDialogBehavior } from '@/hooks'

/**
 * The cart: a slide-over panel above a dimmed page — never a route.
 *
 * Measured from cart(screenshot).png (1290px wide @3x, so ÷3 for CSS): the
 * panel's left edge sits at x=91 → a ~30px strip of dimmed page stays visible,
 * giving a 400px panel at the 430px reference width. The header divider falls
 * at y=247 → an 83px header. Surfaces are cooler than the violet page cards:
 * panel #1A1A24, line item #21212B, footer band #16161F.
 *
 * Mounted once in AppShell so it can open from any screen, and driven entirely
 * by the shared cart store — it holds no cart state of its own.
 */
export function CartDrawer() {
  const { items, total, itemCount, isOpen, isLoading, error: cartError, retry, removeItem, openCart, closeCart } =
    useCart()
  // Browsing and the cart are public; starting a payment needs an account. The
  // payment API refuses an unauthenticated request whatever this UI shows.
  const { user } = useAuth()
  const signedIn = user !== null
  const location = useLocation()
  const navigate = useNavigate()
  const resumeCheckout = (location.state as AuthRouteState | null)?.resumeCheckout === true
  const {
    status,
    error,
    contact,
    contactErrors,
    setContactValue,
    gateway,
    setGateway,
    isgpayAvailable,
    isgpayTestMode,
    indiplexAvailable,
    indiplexTestMode,
    upiPayment,
    termsAccepted,
    setTermsAccepted,
    termsError,
    pay,
    reset,
    awaiting,
  } = useCheckout()
  // Cart first; payment details only after "Proceed to Checkout".
  const [step, setStep] = useState<'cart' | 'checkout'>('cart')
  const inCheckout = step === 'checkout' && itemCount > 0
  const showPayment = inCheckout && signedIn
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const titleRef = useRef<HTMLHeadingElement>(null)

  // The button that moved the step unmounts, so focus goes to the heading.
  const goTo = (next: 'cart' | 'checkout') => {
    setStep(next)
    titleRef.current?.focus()
  }

  useDialogBehavior(isOpen, panelRef, closeCart)

  const finishUpiPayment = useCallback(() => {
    reset()
    closeCart()
  }, [reset, closeCart])

  // A closed-and-reopened drawer should not still be showing the previous
  // attempt's success or failure message.
  //
  // ⚠ Never while a payment is open in another window (§14.3). Resetting would
  // discard the reference this tab is waiting on, and the shopper would come
  // back from a real payment to a cart that had forgotten about it. The poll
  // must survive an accidental Esc or backdrop click.
  useEffect(() => {
    if (!isOpen && !awaiting) reset()
  }, [isOpen, awaiting, reset])
  // Adjusted during render: a reopened drawer, or an emptied cart, starts over.
  // Not while the saved cart is still loading, which would undo a resumed checkout.
  if (!awaiting && (!isOpen || (itemCount === 0 && !isLoading))) {
    if (step !== 'cart') setStep('cart')
  }

  // Back from /login or /register after starting checkout: reopen checkout once
  // so the shopper can review and pay. Only opens it — paying is a fresh click.
  // The item check keeps this from fighting the empty-cart reset above.
  const resuming = resumeCheckout && signedIn
  if (resuming && isOpen && step !== 'checkout' && (itemCount > 0 || isLoading)) {
    setStep('checkout')
  }
  // The flag is cleared, once the drawer is open, so a refresh or Back never
  // reopens it again.
  useEffect(() => {
    if (!resuming) return
    if (!isOpen) openCart()
    else navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null })
  }, [resuming, isOpen, openCart, navigate, location.pathname, location.search, location.hash])

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50">
      {/* Backdrop. Dismissal is duplicated on the header ✕ and Esc, so this
          stays a presentational layer rather than a second focusable control. */}
      <div
        aria-hidden="true"
        onClick={closeCart}
        className="absolute inset-0 bg-slate-900/40 motion-safe:animate-[fade-in_180ms_ease-out]"
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="absolute inset-y-0 right-0 flex w-[min(400px,calc(100vw-30px))] flex-col bg-surface-drawer shadow-[-12px_0_40px_rgba(0,0,0,0.5)] motion-safe:animate-[slide-in-right_220ms_cubic-bezier(0.32,0.72,0,1)] sm:w-[420px] [@media(max-height:640px)]:overflow-y-auto"
      >
        <header className="flex h-[83px] shrink-0 items-center justify-between gap-4 border-b border-border-drawer px-[25px]">
          <h2 ref={titleRef} id={titleId} tabIndex={-1} className="text-[20px] font-bold text-text">
            {inCheckout && !awaiting ? 'Checkout' : 'Your Cart'}
          </h2>

          <button
            type="button"
            onClick={closeCart}
            aria-label="Close cart"
            className="-mr-1 inline-flex size-9 shrink-0 items-center justify-center rounded-pill text-text-muted transition-colors hover:bg-text/5 hover:text-text"
          >
            <X aria-hidden="true" className="size-5" />
          </button>
        </header>

        {/* On a short screen the fixed floor would push Pay Now off-screen, so
            the whole panel scrolls instead. */}
        <div className="min-h-0 flex-1 overflow-y-auto px-[25px] py-6 [@media(max-height:640px)]:flex-none [@media(max-height:640px)]:overflow-visible">
          {cartError && !awaiting && <CartError message={cartError} onRetry={retry} />}

          {/* There is no success state here: paying redirects to Airpay's
              hosted page, and the outcome is confirmed on /order-success after
              the server verifies it with Airpay (AIPAY-DOCS §14.1). */}
          {upiPayment ? (
            <IndiplexAwaitingPanel payment={upiPayment} onDone={finishUpiPayment} />
          ) : awaiting ? (
            /* The shopper is paying in a separate window because Airpay's
               dashboard sends that window to KKChat rather than back here
               (§8.1, §14.3). This tab waits and reports the verified outcome. */
            <CheckoutAwaitingPanel
              orderRef={awaiting.orderRef}
              accessToken={awaiting.accessToken}
            />
          ) : itemCount === 0 ? (
            isLoading ? (
              <CartLoading />
            ) : cartError ? null : (
              <CartEmptyState onBrowse={closeCart} />
            )
          ) : (
            <div className="flex flex-col gap-6">
              {inCheckout ? (
                <>
                  <button
                    type="button"
                    onClick={() => goTo('cart')}
                    disabled={status === 'pending'}
                    className="inline-flex items-center gap-1.5 self-start rounded-md text-[14px] font-semibold text-primary-mid hover:text-primary-end"
                  >
                    <ArrowLeft aria-hidden="true" className="size-4" />
                    Back to cart
                  </button>
                  <PriceSummary items={items} listItems />
                </>
              ) : (
                <>
                  <ul className="flex flex-col gap-3">
                    {items.map((item) => (
                      <CartLineItem key={item.serviceId} item={item} onRemove={removeItem} />
                    ))}
                  </ul>
                  <PriceSummary items={items} />
                </>
              )}

              {showPayment && (
                <>
                  {/* Exactly one gateway takes this payment, and the shopper
                      chooses which (§2.4): an Airpay merchant index, or the ISGPay
                      sandbox when the server offers it to this browser. No MID or
                      credential is in the browser to choose from. */}
                  <CheckoutMerchantChoice
                    value={gateway}
                    isgpayAvailable={isgpayAvailable}
                    isgpayTestMode={isgpayTestMode}
                    indiplexAvailable={indiplexAvailable}
                    indiplexTestMode={indiplexTestMode}
                    disabled={status === 'pending'}
                    onChange={setGateway}
                  />

                  {/* Airpay refuses a payment with neither an email nor a phone
                      number, so one is collected before the handoff (§7.3). */}
                  <CheckoutContactFields
                    values={contact}
                    errors={contactErrors}
                    disabled={status === 'pending'}
                    onChange={setContactValue}
                  />
                </>
              )}

              {inCheckout && <SellerDetails />}

              {inCheckout && (
                // The payment panel carries its own policy links.
                <p className="text-[13px] leading-relaxed text-text-muted">
                  {!showPayment && (
                    <>
                      <PolicyLink to={ROUTES.terms}>Terms & Conditions</PolicyLink> ·{' '}
                      <PolicyLink to={ROUTES.privacy}>Privacy Policy</PolicyLink> ·{' '}
                      <PolicyLink to={ROUTES.refund}>Refund & Cancellation Policy</PolicyLink> ·{' '}
                      <PolicyLink to={ROUTES.serviceDelivery}>Service Delivery Policy</PolicyLink> ·{' '}
                    </>
                  )}
                  <PolicyLink to={ROUTES.grievance}>Grievance Redressal</PolicyLink>
                </p>
              )}
            </div>
          )}
        </div>

        {/* The floor is meaningless with nothing to pay for, and a second Pay
            button while a payment is already open in another window is how a
            shopper ends up paying twice. */}
        {itemCount > 0 && !awaiting && !inCheckout && (
          <StepFooter
            total={total}
            label="Proceed to Checkout"
            note={signedIn ? undefined : 'You need to sign in or create an account to pay.'}
            onNext={() => goTo('checkout')}
          />
        )}
        {inCheckout && !awaiting && !signedIn && (
          <CheckoutSignInPrompt total={total} onNavigate={closeCart} />
        )}
        {!awaiting && showPayment && (
          <CartSummary
            gateway={gateway.kind}
            total={total}
            status={status}
            error={error}
            onPay={pay}
            termsAccepted={termsAccepted}
            termsError={termsError}
            onTermsChange={setTermsAccepted}
          />
        )}
      </div>
    </div>
  )
}

/** Opens in a new tab, so reading a policy never disturbs the checkout. */
function PolicyLink({ to, children }: { to: string; children: string }) {
  return (
    <Link
      to={to}
      target="_blank"
      rel="noopener"
      className="rounded-sm text-text-lavender underline underline-offset-2 hover:text-text"
    >
      {children}
    </Link>
  )
}
