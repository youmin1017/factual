import { GripVerticalIcon } from 'lucide-react'
import { useState } from 'react'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'

const ROW = 52

interface Item {
  id: string
  label: string
  /** What it belongs to, after its name. */
  note?: string
}

/** A list put in another order by dragging its lines, saved together. */
export function ReorderSheet({
  open,
  onOpenChange,
  title,
  description,
  items,
  arrange,
  busy = false,
  onSave,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  items: Array<Item>
  /** The order after `id` was put lower (`dir` 1) or higher (-1), where some lines keep together. */
  arrange?: (ids: Array<string>, id: string, dir: 1 | -1) => Array<string>
  busy?: boolean
  onSave: (ids: Array<string>) => void
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
    >
      {open && (
        <Order items={items} arrange={arrange} busy={busy} onSave={onSave} />
      )}
    </BottomSheet>
  )
}

function Order({
  items,
  arrange,
  busy,
  onSave,
}: {
  items: Array<Item>
  arrange?: (ids: Array<string>, id: string, dir: 1 | -1) => Array<string>
  busy: boolean
  onSave: (ids: Array<string>) => void
}) {
  const [order, setOrder] = useState(() => items.map((i) => i.id))
  /** The line held: where it was, and how far the finger went. */
  const [held, setHeld] = useState<{
    id: string
    from: number
    y: number
    dy: number
  } | null>(null)
  const label = new Map(items.map((i) => [i.id, i.label]))
  const note = new Map(items.map((i) => [i.id, i.note]))
  const last = order.length - 1
  const target = held
    ? Math.max(0, Math.min(last, held.from + Math.round(held.dy / ROW)))
    : 0

  function move(from: number, to: number) {
    if (to < 0 || to > last || to === from) return
    setOrder((was) => {
      const next = was.filter((_, i) => i !== from)
      next.splice(to, 0, was[from])
      return arrange?.(next, was[from], to > from ? 1 : -1) ?? next
    })
  }

  /** How far a line gives way to the one held over it. */
  function shift(i: number): number {
    if (!held || i === held.from) return 0
    if (i > held.from && i <= target) return -ROW
    if (i < held.from && i >= target) return ROW
    return 0
  }

  return (
    <>
      <ul className="border-t border-rule">
        {order.map((id, i) => {
          const mine = held?.id === id
          return (
            <li
              key={id}
              style={{
                height: ROW,
                transform: `translateY(${mine ? held.dy : shift(i)}px)`,
              }}
              className={cn(
                'flex items-center border-b border-rule bg-card pl-4',
                held && !mine && 'transition-transform duration-150',
                mine && 'relative z-10 bg-accent shadow-lg',
              )}
            >
              <span className="min-w-0 flex-1 truncate">
                {label.get(id)}
                {note.get(id) && (
                  <span className="pl-2 text-xs text-muted-foreground">
                    {note.get(id)}
                  </span>
                )}
              </span>
              <button
                type="button"
                aria-label={`移動「${label.get(id) ?? ''}」（上下鍵也可以）`}
                className="flex h-full w-14 shrink-0 touch-none items-center justify-center text-muted-foreground"
                onPointerDown={(e) => {
                  if (e.button !== 0) return
                  e.currentTarget.setPointerCapture(e.pointerId)
                  setHeld({ id, from: i, y: e.clientY, dy: 0 })
                }}
                onPointerMove={(e) => {
                  if (mine) setHeld({ ...held, dy: e.clientY - held.y })
                }}
                onPointerUp={() => {
                  if (mine) move(held.from, target)
                  setHeld(null)
                }}
                onPointerCancel={() => setHeld(null)}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                  e.preventDefault()
                  move(i, i + (e.key === 'ArrowUp' ? -1 : 1))
                }}
              >
                <GripVerticalIcon className="size-5" />
              </button>
            </li>
          )
        })}
      </ul>
      <div className="sticky bottom-0 bg-card px-4 py-3">
        <Button
          className="h-12 w-full text-base"
          disabled={busy || order.every((id, i) => id === items[i]?.id)}
          onClick={() => onSave(order)}
        >
          {busy ? '儲存中…' : '儲存順序'}
        </Button>
      </div>
    </>
  )
}
