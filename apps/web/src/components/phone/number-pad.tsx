import { DeleteIcon } from 'lucide-react'
import { useRef } from 'react'
import { cn } from '#/lib/utils'
import type { PadKey } from '#/lib/quick-entry'

/**
 * The phone's number pad (ADR-156): digits, the decimal point when the
 * currency has minor units (else 00), the four operators for a sum, and
 * delete, which clears everything when held. What a key does to the text
 * is `pressPad` (`quick-entry.ts`).
 */
export function NumberPad({
  minorUnits,
  onKey,
  className,
}: {
  minorUnits: number
  onKey: (key: PadKey) => void
  className?: string
}) {
  const held = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cleared = useRef(false)
  const rows: Array<Array<{ key: PadKey; label: string; op?: boolean }>> = [
    [
      { key: '7', label: '7' },
      { key: '8', label: '8' },
      { key: '9', label: '9' },
      { key: '/', label: '÷', op: true },
    ],
    [
      { key: '4', label: '4' },
      { key: '5', label: '5' },
      { key: '6', label: '6' },
      { key: '*', label: '×', op: true },
    ],
    [
      { key: '1', label: '1' },
      { key: '2', label: '2' },
      { key: '3', label: '3' },
      { key: '-', label: '−', op: true },
    ],
    [
      minorUnits > 0 ? { key: '.', label: '.' } : { key: '00', label: '00' },
      { key: '0', label: '0' },
      { key: 'back', label: '' },
      { key: '+', label: '+', op: true },
    ],
  ]

  function startHold() {
    cleared.current = false
    held.current = setTimeout(() => {
      cleared.current = true
      onKey('clear')
    }, 500)
  }

  function endHold() {
    if (held.current) clearTimeout(held.current)
    held.current = null
  }

  return (
    <div
      className={cn('grid grid-cols-4 gap-px bg-rule select-none', className)}
    >
      {rows.flat().map((k) =>
        k.key === 'back' ? (
          <button
            key={k.key}
            type="button"
            aria-label="刪除（按住清除）"
            onPointerDown={startHold}
            onPointerUp={endHold}
            onPointerLeave={endHold}
            onPointerCancel={endHold}
            onContextMenu={(e) => e.preventDefault()}
            onClick={() => {
              if (!cleared.current) onKey('back')
            }}
            className="flex h-14 items-center justify-center bg-background text-muted-foreground active:bg-accent"
          >
            <DeleteIcon className="size-6" />
          </button>
        ) : (
          <button
            key={k.key}
            type="button"
            onClick={() => onKey(k.key)}
            className={cn(
              'flex h-14 items-center justify-center bg-background font-mono text-2xl active:bg-accent',
              k.op && 'bg-muted text-muted-foreground',
            )}
          >
            {k.label}
          </button>
        ),
      )}
    </div>
  )
}
