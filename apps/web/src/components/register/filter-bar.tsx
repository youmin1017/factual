import { FilterIcon, XIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Amount } from '#/components/amount'
import { queryCompletions } from '#/lib/query'
import { cn } from '#/lib/utils'
import type { Completion, QuerySources } from '#/lib/query'

/**
 * The register's filter (ADR-194): a query (`lib/query.ts`) typed in the
 * register's heading, applied with Enter, kept in the page's address as
 * `?q=`. The word at the caret is completed from the budget's names
 * (`queryCompletions`): Tab, ↓ and Ctrl-n go down the list, Shift-Tab, ↑
 * and Ctrl-p up, Enter takes the one chosen (else applies the query), a
 * click takes one. While a filter is on it says how many transactions it
 * keeps and what they come to on the accounts shown. `/` comes here from
 * the grid; Esc goes back.
 */
export function FilterBar({
  text,
  error,
  summary,
  minorUnits,
  sources,
  onApply,
  onLeave,
  inputRef,
  className,
  label = '篩選交易',
  placeholder = '篩選：cat:飲食 date:thismonth payee:全聯（/）',
  unit = '筆',
}: {
  /** The query in force ('' for none). */
  text: string
  /** Why the query in force could not be read. */
  error: string | null
  /** What the filter keeps; null without a filter. */
  summary: { count: number; total: number } | null
  minorUnits: number
  /** What values are completed from. */
  sources: QuerySources
  /** Applies a query ('' clears it); an error message, or null. */
  onApply: (text: string) => string | null
  /** Back to the grid (Esc, or after applying). */
  onLeave?: () => void
  inputRef?: React.RefObject<HTMLInputElement | null>
  className?: string
  /** What is filtered, for the field's name. */
  label?: string
  placeholder?: string
  /** What the count counts (筆 transactions, 張 invoices). */
  unit?: string
}) {
  const [value, setValue] = useState(text)
  const [problem, setProblem] = useState<string | null>(null)
  const [caret, setCaret] = useState(text.length)
  const [focused, setFocused] = useState(false)
  /** The completion chosen with the keys; -1 for none. */
  const [pick, setPick] = useState(-1)
  /** Esc closed the list until something is typed. */
  const [closed, setClosed] = useState(false)
  const ownRef = useRef<HTMLInputElement>(null)
  const input = inputRef ?? ownRef
  const listRef = useRef<HTMLUListElement>(null)
  /** Where the caret goes after a completion is taken. */
  const pendingCaret = useRef<number | null>(null)
  const shown = problem ?? error

  const completion = queryCompletions(value, caret, sources)
  const options = focused && !closed ? completion.options : []
  const open = options.length > 0

  useEffect(() => {
    const at = pendingCaret.current
    if (at === null) return
    pendingCaret.current = null
    input.current?.setSelectionRange(at, at)
  })
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [pick])

  function apply(next: string) {
    const p = onApply(next.trim())
    setProblem(p)
    if (!p) onLeave?.()
  }

  function take(c: Completion) {
    const after = value.slice(completion.to)
    // A value ends its word; a field waits for its value.
    const gap = c.field || after.startsWith(' ') ? '' : ' '
    const next = value.slice(0, completion.from) + c.word + gap + after
    const at = completion.from + c.word.length + gap.length
    setValue(next)
    setCaret(at)
    setPick(-1)
    setProblem(null)
    pendingCaret.current = at
  }

  function step(dir: 1 | -1) {
    if (!open) return
    setPick((p) =>
      p < 0
        ? dir > 0
          ? 0
          : options.length - 1
        : (p + dir + options.length) % options.length,
    )
  }

  return (
    <div
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm',
        className,
      )}
    >
      <div className="relative min-w-0 flex-1">
        <label className="flex min-w-0 items-center gap-2 rounded-md border border-rule px-2 focus-within:border-ring">
          <FilterIcon
            aria-hidden
            className={cn(
              'size-3.5 shrink-0',
              text ? 'text-kraft-ink' : 'text-muted-foreground',
            )}
          />
          <input
            ref={input}
            value={value}
            aria-label={label}
            aria-autocomplete="list"
            aria-expanded={open}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false)
              setPick(-1)
            }}
            onChange={(e) => {
              setValue(e.target.value)
              setCaret(e.target.selectionStart ?? e.target.value.length)
              setProblem(null)
              setPick(-1)
              setClosed(false)
            }}
            onSelect={(e) =>
              setCaret(e.currentTarget.selectionStart ?? value.length)
            }
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              const ctrl = e.ctrlKey && !e.altKey && !e.metaKey
              if (
                (e.key === 'Tab' && !e.shiftKey) ||
                e.key === 'ArrowDown' ||
                (ctrl && e.key === 'n')
              ) {
                if (!open) return
                e.preventDefault()
                // One left: Tab takes it, as a shell does.
                if (e.key === 'Tab' && options.length === 1)
                  return take(options[0])
                step(1)
              } else if (
                (e.key === 'Tab' && e.shiftKey) ||
                e.key === 'ArrowUp' ||
                (ctrl && e.key === 'p')
              ) {
                if (!open) return
                e.preventDefault()
                step(-1)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                const chosen = open ? options.at(pick) : undefined
                if (pick >= 0 && chosen) take(chosen)
                else apply(value)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                if (open && pick >= 0) {
                  setPick(-1)
                  setClosed(true)
                  return
                }
                setValue(text)
                setProblem(null)
                setPick(-1)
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
        {open && (
          <ul
            ref={listRef}
            role="listbox"
            aria-label="篩選條件"
            className="absolute top-full left-0 z-40 mt-1 max-h-72 w-full min-w-72 overflow-y-auto rounded-md border border-rule bg-popover py-1 text-popover-foreground shadow-md"
          >
            {options.map((c, i) => (
              <li
                key={c.word}
                role="option"
                aria-selected={i === pick}
                className={cn(
                  'flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1',
                  i === pick
                    ? 'bg-accent text-accent-foreground'
                    : 'hover:bg-accent/50',
                )}
                onMouseDown={(e) => {
                  // Keep the focus in the field.
                  e.preventDefault()
                  take(c)
                }}
              >
                <span className="truncate font-mono">{c.label}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {c.hint}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {shown ? (
        <span role="alert" className="text-destructive">
          {shown}
        </span>
      ) : (
        summary && (
          <span className="flex items-baseline gap-2 text-muted-foreground">
            <span>
              {summary.count} {unit}
            </span>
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
