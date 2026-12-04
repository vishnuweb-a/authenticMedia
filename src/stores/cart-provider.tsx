import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'

import { cartService } from '@/services'
import type { CartItem } from '@/types'
import { CartContext, type CartContextValue } from './cart-context'

type CartAction =
  | { type: 'add'; item: CartItem }
  | { type: 'remove'; serviceId: string }
  | { type: 'clear' }
  /** Replace local state with the server's authoritative list. */
  | { type: 'sync'; items: readonly CartItem[] }

function cartReducer(state: readonly CartItem[], action: CartAction): readonly CartItem[] {
  switch (action.type) {
    case 'add':
      // Services are single-purchase; re-adding one must not duplicate the line.
      return state.some((item) => item.serviceId === action.item.serviceId)
        ? state
        : [...state, action.item]
    case 'remove':
      return state.filter((item) => item.serviceId !== action.serviceId)
    case 'clear':
      return []
    case 'sync':
      return action.items
  }
}

/**
 * Cart state is the one genuinely global concern in the app: the header badge,
 * the drawer, and every Add-to-Cart button share it (AGENTS.md §18).
 *
 * Writes are optimistic — the reducer updates immediately so the UI stays
 * instant — and then reconciled against the CartService, which persists to
 * Supabase and returns the authoritative list. A rejected write is rolled back
 * and surfaced with a retry.
 *
 * Prices held here are for display only. The order total is re-resolved from
 * the catalogue server-side at checkout, and checkout refuses to hand off to
 * the gateway if that amount differs from the total shown here.
 */
export function CartProvider({ children }: { children: ReactNode }) {
  const [items, dispatch] = useReducer(cartReducer, [] as readonly CartItem[])
  const [isOpen, setIsOpen] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])
  const lastFailed = useRef<(() => void) | null>(null)

  /**
   * Applies a change optimistically, persists it and reconciles. A rejected
   * write is undone; with no persistence configured the local cart is kept.
   */
  const mutate = useCallback(async function run(
    operation: () => ReturnType<typeof cartService.getCart>,
    change?: CartAction,
    undo?: CartAction,
  ): Promise<boolean> {
    if (change) dispatch(change)
    const result = await operation()

    if (result.ok) {
      dispatch({ type: 'sync', items: result.data })
      setError(null)
      return true
    }

    if (undo && result.error.code === 'cart_write_failed') dispatch(undo)
    lastFailed.current = () => void run(operation, change, undo)
    setError(result.error.message)
    return false
  }, [])

  const applyLoaded = useCallback(function apply(
    result: Awaited<ReturnType<typeof cartService.getCart>>,
  ) {
    if (result.ok) {
      dispatch({ type: 'sync', items: result.data })
      setError(null)
    } else if (result.error.code !== 'offline') {
      // Say so, rather than presenting an unread cart as an empty one.
      lastFailed.current = () => {
        setIsLoading(true)
        void cartService.getCart().then(apply)
      }
      setError(result.error.message)
    }
    setIsLoading(false)
  }, [])

  // Hydrate the persisted cart once on mount.
  useEffect(() => {
    void cartService.getCart().then(applyLoaded)
  }, [applyLoaded])

  const retry = useCallback(() => {
    setError(null)
    lastFailed.current?.()
  }, [])

  const addItem = useCallback(
    (item: CartItem) => {
      const isNew = !itemsRef.current.some((i) => i.serviceId === item.serviceId)
      void mutate(
        () => cartService.addItem(item.serviceId),
        { type: 'add', item },
        isNew ? { type: 'remove', serviceId: item.serviceId } : undefined,
      )
    },
    [mutate],
  )

  const removeItem = useCallback(
    (serviceId: string) => {
      const item = itemsRef.current.find((i) => i.serviceId === serviceId)
      void mutate(
        () => cartService.removeItem(serviceId),
        { type: 'remove', serviceId },
        item ? { type: 'add', item } : undefined,
      )
    },
    [mutate],
  )

  const clear = useCallback(() => {
    void mutate(() => cartService.clear(), { type: 'clear' })
  }, [mutate])

  const refresh = useCallback(() => {
    void mutate(() => cartService.getCart())
  }, [mutate])

  const openCart = useCallback(() => setIsOpen(true), [])
  const closeCart = useCallback(() => setIsOpen(false), [])

  const value = useMemo<CartContextValue>(() => {
    return {
      items,
      total: items.reduce((sum, item) => sum + item.price, 0),
      itemCount: items.length,
      isOpen,
      isLoading,
      error,
      retry,
      addItem,
      removeItem,
      clear,
      refresh,
      hasItem: (serviceId: string) => items.some((item) => item.serviceId === serviceId),
      openCart,
      closeCart,
    }
  }, [
    items,
    isOpen,
    isLoading,
    error,
    retry,
    addItem,
    removeItem,
    clear,
    refresh,
    openCart,
    closeCart,
  ])

  return <CartContext value={value}>{children}</CartContext>
}
