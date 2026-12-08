import { CheckIcon, PlusIcon, SearchIcon } from 'lucide-react'
import { useState } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '#/components/ui/sheet'
import { cn } from '#/lib/utils'

export interface PickerOption {
  id: string
  label: string
  /** Muted, after the label: a category's kind, a payee's last category. */
  hint?: string
  /** Options are listed under their group's name, in the order given. */
  group?: string
}

/**
 * A list picked from on the phone (ADR-156): a sheet from the bottom with a
 * search field and the options, a tap picking one. `options` is called with
 * the query, so the caller ranks them as the grid's completion does;
 * `fresh` offers what was typed as a new value (a new payee).
 */
export function PickerSheet({
  open,
  onOpenChange,
  title,
  selected,
  options,
  onPick,
  fresh,
  onFresh,
  searchPlaceholder = '搜尋',
  autoFocus = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  selected?: string | null
  options: (query: string) => Array<PickerOption>
  onPick: (id: string) => void
  fresh?: (query: string) => string | null
  onFresh?: (value: string) => void
  searchPlaceholder?: string
  /** Opens with the keyboard up, where typing is the usual way (a payee). */
  autoFocus?: boolean
}) {
  const [query, setQuery] = useState('')
  const list = options(query)
  const add = fresh?.(query) ?? null
  const groups: Array<{ name: string; items: Array<PickerOption> }> = []
  for (const o of list) {
    const name = o.group ?? ''
    const last = groups.at(-1)
    if (last && last.name === name) last.items.push(o)
    else groups.push({ name, items: [o] })
  }

  function close(next: boolean) {
    if (!next) setQuery('')
    onOpenChange(next)
  }

  return (
    <Sheet open={open} onOpenChange={close}>
      <SheetContent
        side="bottom"
        className="h-[85dvh] gap-0 rounded-t-xl p-0"
        onOpenAutoFocus={(e) => {
          if (!autoFocus) e.preventDefault()
        }}
      >
        <SheetHeader className="border-b border-rule pb-3">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="sr-only">
            點一下選擇，或輸入文字搜尋
          </SheetDescription>
          <label className="mt-2 flex items-center gap-2 rounded-md border border-input bg-background px-3">
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              autoFocus={autoFocus}
              enterKeyHint="done"
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                if (add && onFresh) {
                  onFresh(add)
                  close(false)
                } else if (list[0]) {
                  onPick(list[0].id)
                  close(false)
                }
              }}
              className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
            />
          </label>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
          {add && onFresh && (
            <button
              type="button"
              onClick={() => {
                onFresh(add)
                close(false)
              }}
              className="flex w-full items-center gap-3 border-b border-rule px-4 py-3.5 text-left active:bg-accent"
            >
              <PlusIcon className="size-4 text-kraft" />
              <span>
                新增「<span className="font-medium">{add}</span>」
              </span>
            </button>
          )}
          {groups.map((g) => (
            <div key={g.name}>
              {g.name && (
                <div className="sticky top-0 bg-muted px-4 py-1.5 text-xs text-muted-foreground">
                  {g.name}
                </div>
              )}
              <ul>
                {g.items.map((o) => (
                  <li key={o.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onPick(o.id)
                        close(false)
                      }}
                      className={cn(
                        'flex w-full items-center gap-3 border-b border-rule px-4 py-3.5 text-left active:bg-accent',
                        o.id === selected && 'bg-kraft/10',
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{o.label}</span>
                      {o.hint && (
                        <span className="max-w-[45%] shrink-0 truncate text-sm text-muted-foreground">
                          {o.hint}
                        </span>
                      )}
                      <CheckIcon
                        className={cn(
                          'size-4 shrink-0 text-kraft',
                          o.id !== selected && 'invisible',
                        )}
                      />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {list.length === 0 && !add && (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">
              沒有符合的項目
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
