import { FilterIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { Amount } from '#/components/amount'
import { cn } from '#/lib/utils'

/**
 * The register's filter (ADR-194): a query (`lib/query.ts`) typed over the
 * register, applied with Enter, kept in the page's address as `?q=`. While
 * a filter is on it says how many transactions it keeps and what they come
 * to on the accounts shown. `/` comes here from the grid; Esc goes back.
 */
export function FilterBar({
  text,
  error,
  summary,
  minorUnits,
  onApply,
  onLeave,
  inputRef,
  className,
}: {
  /** The query in force ('' for none). */
  text: string
  /** Why the query in force could not be read. */
  error: string | null
  /** What the filter keeps; null without a filter. */
  summary: { count: number; total: number } | null
  minorUnits: number
  /** Applies a query ('' clears it); an error message, or null. */
  onApply: (text: string) => string | null
  /** Back to the grid (Esc, or after applying). */
  onLeave?: () => void
  inputRef?: React.Ref<HTMLInputElement>
  className?: string
}) {
  const [value, setValue] = useState(text)
  const [problem, setProblem] = useState<string | null>(null)
  const shown = problem ?? error

  function apply(next: string) {
    const p = onApply(next.trim())
    setProblem(p)
    if (!p) onLeave?.()
  }

  return (
    <div
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm',
        className,
      )}
    >
      <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-rule px-2 focus-within:border-ring">
        <FilterIcon
          aria-hidden
          className={cn(
            'size-3.5 shrink-0',
            text ? 'text-kraft' : 'text-muted-foreground',
          )}
        />
        <input
          ref={inputRef}
          value={value}
          aria-label="篩選交易"
          placeholder="篩選：cat:飲食 date:thismonth payee:全聯 amt:>500（/）"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setValue(e.target.value)
            setProblem(null)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') {
              e.preventDefault()
              apply(value)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setValue(text)
              setProblem(null)
              onLeave?.()
            }
          }}
          className="h-8 min-w-0 flex-1 bg-transparent font-mono outline-none placeholder:font-sans placeholder:text-muted-foreground"
        />
        {text && (
          <button
            type="button"
            aria-label="取消篩選"
            title="取消篩選"
            onClick={() => {
              setValue('')
              apply('')
            }}
            className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        )}
      </label>
      {shown ? (
        <span role="alert" className="text-destructive">
          {shown}
        </span>
      ) : (
        summary && (
          <span className="flex items-baseline gap-2 text-muted-foreground">
            <span>{summary.count} 筆</span>
            <span>合計</span>
            <Amount
              value={summary.total}
              minorUnits={minorUnits}
              className="text-foreground"
            />
          </span>
        )
      )}
    </div>
  )
}
