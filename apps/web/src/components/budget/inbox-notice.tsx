import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { InboxIcon } from 'lucide-react'
import { summaryQuery } from '#/lib/budget'
import { queryWord } from '#/lib/query'
import { cn } from '#/lib/utils'

/** The inbox category generated shares go to when nothing says which (ADR-039). */
const INBOX = '待分類'

/**
 * What waits for the user (ADR-221): transactions in 待分類 and those to
 * review, each a link to every account's register filtered to them. Shown
 * above the budget, on the desktop and the phone; nothing when none wait.
 */
export function InboxNotice({
  budgetId,
  className,
}: {
  budgetId: string
  className?: string
}) {
  const summary = useQuery(summaryQuery(budgetId))
  const s = summary.data
  if (!s || (s.uncategorized === 0 && s.review === 0)) return null
  const items = [
    s.uncategorized > 0 && {
      key: 'inbox',
      text: `${s.uncategorized} 筆待分類`,
      q: queryWord('cat', INBOX),
      hint: '分帳裡找不到對應的類別時先放在「待分類」，在明細改成你的類別',
    },
    s.review > 0 && {
      key: 'review',
      text: `${s.review} 筆待確認`,
      q: 'is:review',
      hint: '別人記的分帳、估計金額的排程：看過後在明細用 :review 確認',
    },
  ].filter((x) => !!x)
  return (
    <p
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-rule px-3 py-1.5 text-sm',
        className,
      )}
    >
      <InboxIcon className="size-4 shrink-0 text-kraft-ink" aria-hidden />
      {items.map((x, i) => (
        <span key={x.key} className="flex items-center gap-3">
          {i > 0 && <span className="text-muted-foreground">·</span>}
          <Link
            to="/b/$budgetId/accounts/$accountId"
            params={{ budgetId, accountId: 'all' }}
            search={{ q: x.q }}
            title={x.hint}
            className="text-kraft-ink underline decoration-kraft/50 underline-offset-4 hover:decoration-kraft"
          >
            {x.text}
          </Link>
        </span>
      ))}
    </p>
  )
}
