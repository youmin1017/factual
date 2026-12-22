import { Logo } from '#/components/logo'
import { Skeleton } from '#/components/ui/skeleton'
import { Wordmark } from '#/components/wordmark'
import { cn } from '#/lib/utils'

// Shown only when a wait is long enough to notice: a page that loads at
// once must not flash.
const late = 'animate-in fade-in-0 fill-mode-backwards duration-300 delay-200'

/** The widths of a line's cells, so the lines read as a table's. */
const LINES = ['w-40', 'w-28', 'w-48', 'w-32', 'w-36', 'w-24', 'w-44', 'w-28']

/** A page whose data is on its way: its title, and a grid's lines. */
export function PageLoading() {
  return (
    <div
      role="status"
      aria-label="載入中"
      className={cn('flex h-full flex-col gap-4', late)}
    >
      <Skeleton className="h-8 w-40" />
      <div className="rounded-md border border-rule">
        <div className="h-8 border-b border-rule bg-card" />
        {LINES.map((width, i) => (
          <div
            key={i}
            className="flex h-8 items-center gap-6 border-b border-rule/60 px-4 last:border-b-0"
          >
            <Skeleton className="h-3 w-12" />
            <Skeleton className={cn('h-3', width)} />
            <Skeleton className="ml-auto h-3 w-16" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Before the app knows who is there: the mark, where the page will be. */
export function Boot() {
  return (
    <div
      role="status"
      aria-label="載入中"
      className={cn(
        // Over whatever waits with it: every route on the way shows one.
        'fixed inset-0 z-50 flex items-center justify-center gap-3 bg-background text-2xl',
        late,
      )}
    >
      <Logo className="size-8" />
      <Wordmark />
    </div>
  )
}
