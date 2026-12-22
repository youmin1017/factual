import { Link, useLocation } from '@tanstack/react-router'
import {
  ListIcon,
  MenuIcon,
  PiggyBankIcon,
  PlusIcon,
  UsersIcon,
} from 'lucide-react'
import { useState } from 'react'
import { usePhoneFrame } from '#/components/phone/context'
import { PAGE_SCROLLER } from '#/components/phone/page'
import { QuickEntrySheet } from '#/components/phone/quick-entry'
import { say } from '#/components/phone/toast'
import { $api } from '#/lib/api'
import { cn } from '#/lib/utils'

/**
 * The phone's tab bar (ADR-156, ADR-234): 預算, 明細, a large ＋ for quick
 * entry in the middle, 分帳, and 更多 (the other pages and the settings). A
 * tap on the tab already open takes its page to the top.
 */
export function PhoneTabBar({
  pageAdd,
}: {
  /** What ＋ adds on the page open, when it is not just a transaction. */
  pageAdd: (() => void) | null
}) {
  const { budget } = usePhoneFrame()
  const path = useLocation({ select: (l) => l.pathname })
  const [entering, setEntering] = useState(false)
  const unread =
    $api.useQuery('get', '/notifications', {}, { refetchOnWindowFocus: true })
      .data?.unread ?? 0

  const base = budget ? `/b/${budget.id}` : null
  const at = {
    budget: base !== null && path === base,
    register: base !== null && path.startsWith(`${base}/accounts/`),
    splitting: path.startsWith('/friends') || path.startsWith('/groups'),
  }
  const more = path !== '/setup' && !Object.values(at).some(Boolean)

  const tab = (on: boolean) =>
    cn(
      'relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[0.7rem] text-muted-foreground active:bg-accent/50',
      // The kraft edge marks the page open, as the sidebar's does.
      on &&
        'font-medium text-foreground before:absolute before:inset-x-5 before:-top-px before:h-0.5 before:rounded-full before:bg-kraft',
    )
  /** The tab of the page already open: to its top, not to itself again. */
  const again = (on: boolean) => (e: React.MouseEvent) => {
    if (!on) return
    const scroller = document.querySelector(
      `[data-scroll-restoration-id="${PAGE_SCROLLER}"]`,
    )
    if (scroller && scroller.scrollTop > 0) {
      e.preventDefault()
      scroller.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  return (
    <>
      <nav
        aria-label="主選單"
        // Over the lists' sticky headings (z-10), which would otherwise pass
        // over the part of ＋ that stands out above the bar; under the
        // register's bar for ticked lines (z-40).
        className="relative z-30 flex h-[calc(3.5rem+env(safe-area-inset-bottom))] shrink-0 items-stretch border-t border-rule bg-background pb-[env(safe-area-inset-bottom)] select-none"
      >
        {budget ? (
          <>
            <Link
              to="/b/$budgetId"
              params={{ budgetId: budget.id }}
              onClick={again(at.budget)}
              aria-current={at.budget ? 'page' : undefined}
              className={tab(at.budget)}
            >
              <PiggyBankIcon className="size-5" />
              預算
            </Link>
            <Link
              to="/b/$budgetId/accounts/$accountId"
              params={{ budgetId: budget.id, accountId: 'all' }}
              onClick={again(at.register)}
              aria-current={at.register ? 'page' : undefined}
              className={tab(at.register)}
            >
              <ListIcon className="size-5" />
              明細
            </Link>
            <div className="flex flex-1 items-center justify-center">
              <button
                type="button"
                aria-label="記一筆"
                onClick={() => (pageAdd ? pageAdd() : setEntering(true))}
                className="flex size-13 -translate-y-2.5 items-center justify-center rounded-full bg-kraft text-primary-foreground shadow-lg ring-4 ring-background transition-transform active:scale-95"
              >
                <PlusIcon className="size-7" />
              </button>
            </div>
            <Link
              to="/friends"
              onClick={again(at.splitting)}
              aria-current={at.splitting ? 'page' : undefined}
              className={tab(at.splitting)}
            >
              <UsersIcon className="size-5" />
              分帳
            </Link>
          </>
        ) : (
          <div className="flex-[4]" />
        )}
        <Link
          to="/more"
          onClick={again(more)}
          aria-current={more ? 'page' : undefined}
          className={tab(more)}
        >
          <span className="relative">
            <MenuIcon className="size-5" />
            {unread > 0 && (
              <span
                role="img"
                aria-label={`${unread} 則未讀通知`}
                className="absolute -top-0.5 -right-1 size-2 rounded-full bg-kraft ring-2 ring-background"
              />
            )}
          </span>
          更多
        </Link>
      </nav>
      {budget && (
        <QuickEntrySheet
          budget={budget}
          open={entering}
          onOpenChange={setEntering}
          onSaved={(message) => say(message)}
        />
      )}
    </>
  )
}
