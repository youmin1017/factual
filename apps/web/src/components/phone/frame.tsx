import {
  Outlet,
  useBlocker,
  useMatches,
  useParams,
  useRouter,
} from '@tanstack/react-router'
import { useTheme } from 'next-themes'
import { useCallback, useEffect, useState } from 'react'
import { PhoneFrameContext } from '#/components/phone/context'
import { PhonePage } from '#/components/phone/page'
import { closeTopSheet, useOpenSheets } from '#/components/phone/sheet-stack'
import { PhoneTabBar } from '#/components/phone/tab-bar'
import { PhoneToaster } from '#/components/phone/toast'
import { TooltipProvider } from '#/components/ui/tooltip'
import { homeBudget } from '#/lib/budget'
import type { CurrentUser } from '#/lib/auth'
import type { Budget } from '#/lib/budget'

/**
 * The app's frame on the phone (ADR-234): the page, which has its own bar,
 * and the tab bar under it; no top bar, sidebar or status line. A page
 * made for the desktop alone is given a bar with its name and a way back.
 */
export function PhoneFrame({
  user,
  budgets,
}: {
  user: CurrentUser
  budgets: Array<Budget>
}) {
  const { budgetId } = useParams({ strict: false })
  // 分帳 and the settings have no budget in their address: the tabs keep
  // leading to the one seen last.
  const [last, setLast] = useState(budgetId)
  useEffect(() => {
    if (budgetId) setLast(budgetId)
  }, [budgetId])
  const budget =
    budgets.find((b) => b.id === (budgetId ?? last)) ?? homeBudget(budgets)
  const [pageAdd, setAdd] = useState<(() => void) | null>(null)
  // A function given to a state's setter would be called: it is wrapped.
  const setPageAdd = useCallback(
    (add: (() => void) | null) => setAdd(() => add),
    [],
  )
  const match = useMatches().at(-1)
  const own = match?.staticData.phone ?? false

  return (
    <PhoneFrameContext value={{ user, budgets, budget, setPageAdd }}>
      <div className="flex h-dvh flex-col overflow-hidden">
        <SheetBackGuard />
        <ThemeColor />
        <main className="min-h-0 flex-1">
          {own ? (
            <Outlet />
          ) : (
            <PhonePage
              title={match?.staticData.crumb ?? 'Factual'}
              back={budget ? { to: '/more' } : undefined}
              bodyClassName="px-4 py-5"
            >
              <TooltipProvider>
                <Outlet />
              </TooltipProvider>
            </PhonePage>
          )}
        </main>
        <PhoneTabBar pageAdd={pageAdd} />
        <PhoneToaster />
      </div>
    </PhoneFrameContext>
  )
}

/** The back gesture closes the sheet on top before it leaves the page. */
function SheetBackGuard() {
  const { history } = useRouter()
  const open = useOpenSheets()
  // The page the app was opened on has nothing behind it, and going back
  // from it leaves the app before anything can be asked: it gets itself
  // behind it.
  useEffect(() => {
    if (open === 0 || history.canGoBack()) return
    history.push(history.location.href, undefined, { ignoreBlocker: true })
  }, [open, history])
  useBlocker({
    shouldBlockFn: ({ action }) => action === 'BACK' && closeTopSheet(),
    enableBeforeUnload: false,
    disabled: open === 0,
  })
  return null
}

/** The browser's own bars in the page's colour, in both themes. */
function ThemeColor() {
  const { resolvedTheme } = useTheme()
  useEffect(() => {
    let meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    )
    if (!meta) {
      meta = document.createElement('meta')
      meta.name = 'theme-color'
      document.head.append(meta)
    }
    meta.content = getComputedStyle(document.body).backgroundColor
  }, [resolvedTheme])
  return null
}
