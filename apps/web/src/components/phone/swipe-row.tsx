import { useRef, useState } from 'react'
import { cn } from '#/lib/utils'

const OPEN = 88
const FIRE = 72
const LONG_PRESS = 500

/**
 * A card that is tapped, held or swiped (ADR-156): a tap opens it, holding
 * it ticks it, swiping right does `start` at once (clearing a transaction),
 * swiping left shows `end`'s button (deleting), tapped to do it. Vertical
 * moves scroll the list as usual.
 */
export function SwipeRow({
  onTap,
  onLongPress,
  start,
  end,
  selecting = false,
  selected = false,
  children,
  className,
}: {
  onTap: () => void
  onLongPress?: () => void
  start?: { label: string; className: string; onAction: () => void }
  end?: { label: string; className: string; onAction: () => void }
  /** While ticking several, a tap ticks and swipes do nothing. */
  selecting?: boolean
  selected?: boolean
  children: React.ReactNode
  className?: string
}) {
  const [offset, setOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const gesture = useRef<{
    x: number
    y: number
    from: number
    axis: 'x' | 'y' | null
    held: boolean
    timer: ReturnType<typeof setTimeout> | null
  } | null>(null)

  function stopTimer() {
    const g = gesture.current
    if (g?.timer) clearTimeout(g.timer)
    if (g) g.timer = null
  }

  function down(e: React.PointerEvent) {
    if (e.button !== 0) return
    gesture.current = {
      x: e.clientX,
      y: e.clientY,
      from: offset,
      axis: null,
      held: false,
      timer: onLongPress
        ? setTimeout(() => {
            if (!gesture.current) return
            gesture.current.held = true
            onLongPress()
          }, LONG_PRESS)
        : null,
    }
  }

  function move(e: React.PointerEvent) {
    const g = gesture.current
    if (!g) return
    const dx = e.clientX - g.x
    const dy = e.clientY - g.y
    if (g.axis === null) {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) && !selecting) {
        g.axis = 'x'
        stopTimer()
        setDragging(true)
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      } else if (Math.abs(dy) > 8 || Math.abs(dx) > 8) {
        g.axis = 'y'
        stopTimer()
      }
    }
    if (g.axis !== 'x') return
    const max = start ? OPEN : 0
    const min = end ? -OPEN : 0
    setOffset(Math.max(min, Math.min(max, g.from + dx)))
  }

  function up() {
    const g = gesture.current
    gesture.current = null
    if (!g) return
    if (g.timer) clearTimeout(g.timer)
    setDragging(false)
    if (g.axis === 'x') {
      if (offset >= FIRE && start) {
        start.onAction()
        setOffset(0)
      } else if (offset <= -OPEN / 2 && end) setOffset(-OPEN)
      else setOffset(0)
      return
    }
    if (g.axis === 'y' || g.held) return
    if (offset !== 0) {
      setOffset(0)
      return
    }
    onTap()
  }

  function cancel() {
    stopTimer()
    gesture.current = null
    setDragging(false)
    setOffset(0)
  }

  return (
    <div className={cn('relative overflow-hidden', className)}>
      {start && offset > 0 && (
        <div
          className={cn(
            'absolute inset-y-0 left-0 flex items-center px-5 text-sm font-medium',
            start.className,
          )}
          style={{ width: Math.max(offset, 0) }}
        >
          {offset >= FIRE / 2 && start.label}
        </div>
      )}
      {end && offset < 0 && (
        <button
          type="button"
          onClick={() => {
            setOffset(0)
            end.onAction()
          }}
          className={cn(
            'absolute inset-y-0 right-0 flex items-center justify-center text-sm font-medium',
            end.className,
          )}
          style={{ width: OPEN }}
        >
          {end.label}
        </button>
      )}
      <div
        role="button"
        tabIndex={0}
        aria-pressed={selecting ? selected : undefined}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onTap()
          }
        }}
        className={cn(
          'relative touch-pan-y bg-background select-none',
          !dragging && 'transition-transform duration-200',
          selected && 'bg-kraft/15',
        )}
        style={{ transform: `translateX(${offset}px)` }}
      >
        {children}
      </div>
    </div>
  )
}
