import { DeleteIcon } from 'lucide-react'
import { useRef } from 'react'
import { cn } from '#/lib/utils'
import type { PadKey } from '#/lib/quick-entry'

/**
 * The phone's number pad (ADR-156): digits, the decimal point when the
 * currency has minor units (else 00), the four operators for a sum, and
 * delete, which clears everything when held. What a key does to the text
 * is `pressPad` (`quick-entry.ts`). The keys answer the finger going down,
 * so typing fast loses none, and are lower on a short screen.
 */
export function NumberPad({
  minorUnits,
  onKey,
  operators = true,
  className,
}: {
  minorUnits: number
  onKey: (key: PadKey) => void
  /** Without them the pad has three columns (a count, a percentage). */
  operators?: boolean
  className?: string
}) {
  const held = useRef<ReturnType<typeof setTimeout> | null>(null)
  const op = (key: PadKey, label: string) => ({ key, label, op: true })
  const digit = (key: PadKey) => ({ key, label: key, op: false })
  const keys = [
    digit('7'),
    digit('8'),
    digit('9'),
    op('/', '÷'),
    digit('4'),
    digit('5'),
    digit('6'),
    op('*', '×'),
    digit('1'),
    digit('2'),
    digit('3'),
    op('-', '−'),
    digit(minorUnits > 0 ? '.' : '00'),
    digit('0'),
    digit('back'),
    op('+', '+'),
  ].filter((k) => operators || !k.op)

  function startHold() {
    held.current = setTimeout(() => {
      held.current = null
      onKey('clear')
    }, 500)
  }

  function endHold() {
    if (held.current) clearTimeout(held.current)
    held.current = null
  }

  return (
    <div
      className={cn(
        'grid touch-manipulation gap-px bg-rule select-none',
        operators ? 'grid-cols-4' : 'grid-cols-3',
        className,
      )}
    >
      {keys.map((k) => (
        <button
          key={k.key}
          type="button"
          aria-label={k.key === 'back' ? '刪除（按住清除）' : undefined}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            onKey(k.key)
            if (k.key === 'back') startHold()
          }}
          onPointerUp={endHold}
          onPointerLeave={endHold}
          onPointerCancel={endHold}
          onContextMenu={(e) => e.preventDefault()}
          // Enter and Space, which send no pointer.
          onClick={(e) => {
            if (e.detail === 0) onKey(k.key)
          }}
          className={cn(
            'flex h-13 items-center justify-center bg-card font-mono text-2xl active:bg-accent [@media(max-height:700px)]:h-11',
            k.op && 'bg-muted text-xl text-muted-foreground',
            k.key === 'back' && 'text-muted-foreground',
          )}
        >
          {k.key === 'back' ? <DeleteIcon className="size-6" /> : k.label}
        </button>
      ))}
    </div>
  )
}
