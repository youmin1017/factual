import { useEffect, useEffectEvent } from 'react'

// The mouse in a grid, the same everywhere (ADR-254). In Vim mode a click
// moves the cursor, a double click edits with the caret where it was, a
// click on a tick box switches it, and Shift-click or dragging over lines
// selects them, as V does. Standard mode edits at a click (ADR-155).

/** A click on a grid's cell. */
export interface Click {
  /** Asks to edit at once: a double click, or a click on a tick box. */
  enter: boolean
  /** Shift held: select up to here. */
  extend: boolean
  /** Ctrl or ⌘ held. */
  toggle: boolean
}

export function clickOf(e: React.MouseEvent): Click {
  const tick = (e.target as Element).closest('[data-tick]')
  return {
    // The second press of a double click on a tick box does not switch it back.
    enter: e.detail === (tick ? 1 : 2),
    extend: e.shiftKey,
    toggle: e.ctrlKey || e.metaKey,
  }
}

/** The Shift-click a drag is, line by line. */
export const EXTEND: Click = { enter: false, extend: true, toggle: false }

/**
 * Whether the mouse was pressed beside the lines, under the last one or on
 * the head: there it leaves the cell being typed in, keeping what was typed,
 * and ends a selection. `lines` finds what a line is, with what opens under it.
 */
export function pressedBeside(
  e: React.MouseEvent,
  lines = '[data-row-id]',
): boolean {
  if (e.button !== 0) return false
  return !(e.target as Element).closest(`${lines}, [data-cell-editor]`)
}

/** How often the selection grows while the mouse is held past the edge. */
const EDGE_MS = 60

/**
 * Dragging over a grid's lines (its `data-line` ones in `scrollRef`):
 * `extend` is called with each line the mouse comes to, as a Shift-click on
 * it would be; past the top or the bottom with the next one on, which the
 * grid scrolls to. Null while lines are not selected so (standard mode, a
 * cell being typed in).
 */
export function useLineDrag(
  scrollRef: React.RefObject<HTMLElement | null>,
  extend: ((line: number) => void) | null,
) {
  const onLine = useEffectEvent((line: number) => {
    extend?.(line)
  })
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    /** The line reached so far; null while nothing is dragged. */
    let last: number | null = null
    let y = 0
    let timer: number | undefined

    const go = (line: number) => {
      if (line === last) return
      last = line
      onLine(line)
    }
    const follow = () => {
      if (last === null) return
      const view = el.getBoundingClientRect()
      const head = el.querySelector<HTMLElement>('[data-head]')
      const top = view.top + (head?.offsetHeight ?? 0)
      // Past an edge: the next line on, once it is there.
      const step = y < top ? -1 : y > view.bottom ? 1 : 0
      if (step !== 0) {
        if (el.querySelector(`[data-line="${last + step}"]`)) go(last + step)
        return
      }
      // The line under the mouse, or over it when that is a line's details.
      let at: number | null = null
      for (const line of el.querySelectorAll<HTMLElement>('[data-line]')) {
        if (line.getBoundingClientRect().top <= y) {
          at = Math.max(at ?? 0, Number(line.dataset.line))
        }
      }
      if (at !== null) go(at)
    }
    const move = (e: PointerEvent) => {
      // Let go outside the window.
      if (!(e.buttons & 1)) return stop()
      y = e.clientY
      follow()
    }
    const stop = () => {
      last = null
      window.clearInterval(timer)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
    const down = (e: PointerEvent) => {
      stop()
      if (e.pointerType !== 'mouse' || e.button !== 0) return
      if (e.shiftKey || e.ctrlKey || e.metaKey) return
      const target = e.target as Element
      if (target.closest('button, a, input, [data-cell-editor], [data-tick]'))
        return
      const line = target.closest<HTMLElement>('[data-line]')
      if (!line) return
      last = Number(line.dataset.line)
      y = e.clientY
      timer = window.setInterval(follow, EDGE_MS)
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', stop)
      window.addEventListener('pointercancel', stop)
    }
    el.addEventListener('pointerdown', down)
    return () => {
      stop()
      el.removeEventListener('pointerdown', down)
    }
  }, [scrollRef])
}
