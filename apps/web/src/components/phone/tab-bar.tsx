import { Link, useLocation } from '@tanstack/react-router'
import {
  ListIcon,
  MenuIcon,
  PiggyBankIcon,
  PlusIcon,
  UsersIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { QuickEntrySheet } from '#/components/phone/quick-entry'
import { useSidebar } from '#/components/ui/sidebar'
import { cn } from '#/lib/utils'
import type { Budget } from '#/lib/budget'

/**
 * The phone's tab bar (ADR-156, ADR-180): 預算, 明細, a large ＋ for quick
 * entry in the middle, 分帳, and 更多, which opens the sidebar (the
 * accounts one by one, schedules, goals, payees, settings).
 */
export function PhoneTabBar({ budget }: { budget: Budget | undefined }) {
  const path = useLocation({ select: (l) => l.pathname })
  const { setOpenMobile } = useSidebar()
  const [entering, setEntering] = useState(false)
  const [said, setSaid] = useState<string | null>(null)

  // What was saved shows for a few seconds above the bar.
  useEffect(() => {
    if (!said) return
    const t = setTimeout(() => setSaid(null), 3500)
    return () => clearTimeout(t)
  }, [said])

  const base = budget ? `/b/${budget.id}` : null
  const at = {
    budget: base !== null && path === base,
    register:
      base !== null &&
      path.startsWith(`${base}/accounts/`) &&
      path !== `${base}/accounts/`,
    splitting: path.startsWith('/friends') || path.startsWith('/groups'),
  }
  const tab =
    'flex flex-1 flex-col items-center justify-center gap-0.5 text-[0.7rem] text-muted-foreground'
  const active = 'text-foreground'

  return (
    <>
      {said && (
        <div
          role="status"
          className="pointer-events-none fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 rounded-lg border border-rule bg-popover px-4 py-2.5 text-sm shadow-lg"
        >
          {said}
        </div>
      )}
      <nav
        aria-label="主選單"
        className="flex h-[calc(3.5rem+env(safe-area-inset-bottom))] shrink-0 items-stretch border-t border-rule bg-background pb-[env(safe-area-inset-bottom)]"
      >
        {budget ? (
          <>
            <Link
              to="/b/$budgetId"
              params={{ budgetId: budget.id }}
              className={cn(tab, at.budget && active)}
            >
              <PiggyBankIcon className="size-5" />
              預算
            </Link>
            <Link
              to="/b/$budgetId/accounts/$accountId"
              params={{ budgetId: budget.id, accountId: 'all' }}
              className={cn(tab, at.register && active)}
            >
              <ListIcon className="size-5" />
              明細
            </Link>
            <div className="flex flex-1 items-center justify-center">
              <button
                type="button"
                aria-label="記一筆"
                onClick={() => setEntering(true)}
                className="flex size-12 -translate-y-2 items-center justify-center rounded-full bg-kraft text-primary-foreground shadow-md active:scale-95"
              >
                <PlusIcon className="size-7" />
              </button>
            </div>
            <Link to="/friends" className={cn(tab, at.splitting && active)}>
              <UsersIcon className="size-5" />
              分帳
            </Link>
          </>
        ) : (
          <div className="flex-[4]" />
        )}
        <button
          type="button"
          className={tab}
          onClick={() => setOpenMobile(true)}
        >
          <MenuIcon className="size-5" />
          更多
        </button>
      </nav>
      {budget && (
        <QuickEntrySheet
          budget={budget}
          open={entering}
          onOpenChange={setEntering}
          onSaved={setSaid}
        />
      )}
    </>
  )
}
