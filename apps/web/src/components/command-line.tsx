import { useEffect, useRef, useState } from 'react'
import { completion, cycle, matchCommands } from '#/lib/commands'
import { pressKeys } from '#/lib/editorStatus'
import { cn } from '#/lib/utils'
import type { Command } from '#/lib/commands'

/**
 * A grid's `:` command line with completion (lib/commands.ts): while it is
 * open, the commands matching what is typed are listed above it with what
 * they do; Tab / Shift-Tab (or Ctrl-n / Ctrl-p) put the next or previous on
 * the line, cycling as Vim's wildmenu, and a click takes one. Every other
 * key goes to the grid's key feed (Enter runs, Esc or a click elsewhere
 * leaves).
 */
export function CommandLine({
  value,
  onChange,
  onKeyDown,
  commands,
  prompt = ':',
}: {
  value: string
  onChange: (value: string) => void
  /** The grid's key feed (`feed.onTextKeyDown`). */
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  commands: Array<Command>
  /** What the line starts with (`:'<,'>` over a selection). */
  prompt?: string
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  // While cycling: what was typed before, the option shown, and the text it
  // put on the line (typing anything else ends the cycle).
  const [cycling, setCycling] = useState<{
    typed: string
    pick: number
    shown: string
  } | null>(null)
  const active = cycling?.shown === value ? cycling : null
  const typed = active ? active.typed : value
  const options = matchCommands(commands, typed)
  const pick = active ? active.pick : -1

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [pick])

  function take(index: number) {
    const c = options.at(index)
    if (!c) return
    const shown = completion(c)
    setCycling({ typed, pick: index, shown })
    onChange(shown)
  }

  function step(dir: 1 | -1) {
    if (options.length === 0) return
    take(cycle(options, pick, dir))
  }

  return (
    <div className="relative flex w-full items-center">
      {options.length > 0 && (
        <ul
          ref={listRef}
          role="listbox"
          aria-label="指令"
          className="absolute bottom-full left-0 z-40 mb-1 max-h-64 w-full max-w-2xl overflow-y-auto rounded-md border border-rule bg-popover py-1 font-sans text-popover-foreground shadow-md"
        >
          {options.map((c, i) => (
            <li
              key={c.name}
              role="option"
              aria-selected={i === pick}
              className={cn(
                'flex cursor-pointer items-baseline gap-3 px-3 py-1 text-sm',
                i === pick
                  ? 'bg-accent text-accent-foreground'
                  : 'hover:bg-accent/50',
              )}
              onMouseDown={(e) => {
                // Keep the focus on the line.
                e.preventDefault()
                take(i)
                inputRef.current?.focus()
              }}
            >
              <span className="shrink-0 font-mono">
                <span className="text-kraft-ink">:</span>
                {c.name}
                {c.args && (
                  <span className="text-muted-foreground"> {c.args}</span>
                )}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {c.does}
              </span>
            </li>
          ))}
        </ul>
      )}
      <label className="flex w-full items-center">
        <span className="text-kraft-ink">{prompt}</span>
        <input
          ref={inputRef}
          autoFocus
          value={value}
          aria-label="指令"
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          // A click elsewhere leaves it, as Esc does; another window does not.
          onBlur={() => {
            if (document.hasFocus()) pressKeys(['<Esc>'])
          }}
          onKeyDown={(e) => {
            const back = e.key === 'Tab' ? e.shiftKey : e.key === 'p'
            if (
              !e.nativeEvent.isComposing &&
              (e.key === 'Tab' ||
                (e.ctrlKey && !e.altKey && (e.key === 'n' || e.key === 'p')))
            ) {
              e.preventDefault()
              step(back ? -1 : 1)
              return
            }
            onKeyDown(e)
          }}
          className="flex-1 bg-transparent px-1 outline-none"
        />
      </label>
    </div>
  )
}
