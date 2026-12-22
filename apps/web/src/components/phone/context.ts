import { createContext, use, useEffect, useRef } from 'react'
import type { CurrentUser } from '#/lib/auth'
import type { Budget } from '#/lib/budget'

/** What the phone's frame knows, for the pages without a budget in their address. */
export interface PhoneFrameValue {
  user: CurrentUser
  budgets: Array<Budget>
  /** The budget in the address, else the one seen last, else the default. */
  budget: Budget | undefined
  /** What the tab bar's ＋ does on the page open (`usePageAdd`). */
  setPageAdd: (add: (() => void) | null) => void
}

export const PhoneFrameContext = createContext<PhoneFrameValue | null>(null)

export function usePhoneFrame(): PhoneFrameValue {
  const value = use(PhoneFrameContext)
  if (!value) throw new Error('outside the phone frame')
  return value
}

/**
 * While the page is open the tab bar's ＋ adds what the page is about: in a
 * group an expense of the group, in an account a transaction of it. Null
 * leaves it to the ordinary quick entry.
 */
export function usePageAdd(add: (() => void) | null): void {
  const { setPageAdd } = usePhoneFrame()
  const latest = useRef(add)
  useEffect(() => {
    latest.current = add
  })
  const on = add !== null
  useEffect(() => {
    if (!on) return
    setPageAdd(() => latest.current?.())
    return () => setPageAdd(null)
  }, [on, setPageAdd])
}
