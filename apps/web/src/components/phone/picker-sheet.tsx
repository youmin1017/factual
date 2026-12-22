import { PlusIcon, SearchIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { ListHeading, Tick, rowClass } from '#/components/phone/page'
import { cn } from '#/lib/utils'

export interface PickerOption {
  id: string
  label: string
  /** Muted, after the label: a category's kind, a payee's last category. */
  hint?: string
  /** Options are listed under their group's name, in the order given. */
  group?: string
}

/** Options given in order, gathered under their groups' names. */
function groupsOf<T extends { group?: string }>(
  list: Array<T>,
): Array<{ name: string; items: Array<T> }> {
  const groups: Array<{ name: string; items: Array<T> }> = []
  for (const o of list) {
    const name = o.group ?? ''
    const last = groups.at(-1)
    if (last && last.name === name) last.items.push(o)
    else groups.push({ name, items: [o] })
  }
  return groups
}

/** From this many choices on, a list can be searched. */
const SEARCHED = 8

/** The search field at the top of a sheet or a page. */
export function SearchField({
  value,
  onChange,
  onEnter,
  className,
  ...props
}: Omit<React.ComponentProps<'input'>, 'value' | 'onChange'> & {
  value: string
  onChange: (value: string) => void
  onEnter?: () => void
}) {
  return (
    <label
      className={cn(
        'flex items-center gap-2 rounded-lg bg-muted pr-1 pl-3',
        className,
      )}
    >
      <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        enterKeyHint={onEnter ? 'done' : 'search'}
        autoComplete="off"
        autoCorrect="off"
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
          e.preventDefault()
          if (onEnter) onEnter()
          else e.currentTarget.blur()
        }}
        className="h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        {...props}
      />
      {value && (
        <button
          type="button"
          aria-label="清除"
          onClick={() => onChange('')}
          className="flex size-9 items-center justify-center text-muted-foreground"
        >
          <XIcon className="size-4" />
        </button>
      )}
    </label>
  )
}

/**
 * A list picked from on the phone (ADR-156): a sheet from the bottom with
 * the options, a tap picking one, and a search field when there are many.
 * `options` is called with the query, so the caller ranks them as the
 * grid's completion does; `fresh` offers what was typed as a new value (a
 * new payee).
 */
export function PickerSheet({
  open,
  onOpenChange,
  title,
  description,
  selected,
  options,
  onPick,
  fresh,
  onFresh,
  searchPlaceholder = '搜尋',
  autoFocus = false,
  keepOpen = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: React.ReactNode
  selected?: string | null
  options: (query: string) => Array<PickerOption>
  onPick: (id: string) => void
  fresh?: (query: string) => string | null
  onFresh?: (value: string) => void
  searchPlaceholder?: string
  /** Opens with the keyboard up, where typing is the usual way (a payee). */
  autoFocus?: boolean
  /** The caller closes it once picked: another sheet follows. */
  keepOpen?: boolean
}) {
  const [query, setQuery] = useState('')
  const list = open ? options(query) : []
  const add = fresh?.(query) ?? null
  const searched = Boolean(fresh) || query !== '' || list.length >= SEARCHED

  function close(next: boolean) {
    if (!next) setQuery('')
    onOpenChange(next)
  }

  function pick(id: string) {
    if (keepOpen) setQuery('')
    else close(false)
    onPick(id)
  }

  function make(value: string) {
    close(false)
    onFresh?.(value)
  }

  return (
    <BottomSheet
      open={open}
      onOpenChange={close}
      title={title}
      description={description}
      size={searched ? 'tall' : 'auto'}
      focus={autoFocus}
      bodyClassName="flex flex-col"
    >
      {searched && (
        <div className="sticky top-0 z-20 bg-card px-4 pb-2">
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder={searchPlaceholder}
            onEnter={() => {
              if (add && onFresh) make(add)
              else if (list[0]) pick(list[0].id)
            }}
          />
        </div>
      )}
      {add && onFresh && (
        <button type="button" onClick={() => make(add)} className={rowClass}>
          <PlusIcon className="size-5 text-kraft-ink" />
          <span className="min-w-0 truncate">
            新增「<span className="font-medium">{add}</span>」
          </span>
        </button>
      )}
      {groupsOf(list).map((g, i) => (
        <section key={`${g.name}:${i}`}>
          {g.name && (
            <ListHeading className="static bg-transparent backdrop-blur-none">
              {g.name}
            </ListHeading>
          )}
          <ul>
            {g.items.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  onClick={() => pick(o.id)}
                  aria-current={o.id === selected || undefined}
                  className={rowClass}
                >
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.hint && (
                    <span className="max-w-[45%] shrink-0 truncate text-sm text-muted-foreground">
                      {o.hint}
                    </span>
                  )}
                  {selected !== undefined && selected !== null && (
                    <Tick on={o.id === selected} />
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {list.length === 0 && !add && (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">
          沒有符合的項目
        </p>
      )}
    </BottomSheet>
  )
}

export interface CategoryOption {
  id: string
  /** Its own name; the group says what it is under. */
  name: string
  /** The whole path, which a search looks in and shows. */
  path: string
  group: string
  /** What its budget has left, when it has one. */
  left?: { text: string; short: boolean }
}

/**
 * The categories as a board (ADR-234): three to a line under their parents,
 * each with what its budget has left, so most of them are in view at once
 * and one tap away. Typing makes it a list of what matches.
 */
export function CategorySheet({
  open,
  onOpenChange,
  title = '類別',
  selected,
  frequent = [],
  options,
  search,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: string
  selected?: string | null
  /** The ones used most, put before the others. */
  frequent?: Array<string>
  options: Array<CategoryOption>
  /** What matches a query, best first. */
  search: (query: string) => Array<CategoryOption>
  onPick: (id: string) => void
}) {
  const [query, setQuery] = useState('')
  const found = open && query.trim() ? search(query) : null
  const byId = new Map(options.map((o) => [o.id, o]))
  const often = frequent.flatMap((id) => {
    const o = byId.get(id)
    return o ? [{ ...o, group: '常用' }] : []
  })

  function close(next: boolean) {
    if (!next) setQuery('')
    onOpenChange(next)
  }

  function pick(id: string) {
    close(false)
    onPick(id)
  }

  return (
    <BottomSheet open={open} onOpenChange={close} title={title} size="tall">
      <div className="sticky top-0 z-20 bg-card px-4 pb-2">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="搜尋類別"
          onEnter={() => {
            if (found?.[0]) pick(found[0].id)
          }}
        />
      </div>
      {found ? (
        <ul>
          {found.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                onClick={() => pick(o.id)}
                className={rowClass}
              >
                <span className="min-w-0 flex-1 truncate">{o.path}</span>
                {o.left && <Left left={o.left} />}
              </button>
            </li>
          ))}
          {found.length === 0 && (
            <li className="px-4 py-10 text-center text-sm text-muted-foreground">
              沒有符合的類別
            </li>
          )}
        </ul>
      ) : (
        <div className="pb-4">
          {groupsOf([...often, ...(open ? options : [])]).map((g, i) => (
            <section key={`${g.name}:${i}`}>
              <h3 className="truncate px-4 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">
                {g.name}
              </h3>
              <div className="grid grid-cols-3 gap-2 px-4">
                {g.items.map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => pick(o.id)}
                    aria-current={o.id === selected || undefined}
                    className={cn(
                      'flex min-h-13 min-w-0 flex-col items-start justify-center rounded-lg border border-rule bg-background px-2.5 py-1.5 text-left active:bg-accent',
                      o.id === selected && 'border-kraft bg-kraft/15',
                    )}
                  >
                    <span className="w-full truncate text-sm">{o.name}</span>
                    {o.left && <Left left={o.left} />}
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </BottomSheet>
  )
}

function Left({ left }: { left: { text: string; short: boolean } }) {
  return (
    <span
      className={cn(
        'amount max-w-full truncate text-xs text-muted-foreground',
        left.short && 'text-destructive',
      )}
    >
      {left.text}
    </span>
  )
}
