import { useEffect, useRef } from 'react'
import {
  halfView,
  keepInView,
  pageView,
  revealTop,
  scrollStep,
} from '#/lib/scroll'
import type { LineBox } from '#/lib/scroll'

// The grids' scrolling, the same everywhere (the math in `src/lib/scroll.ts`):
// the cursor's line is kept in view below the sticky column heads, <C-d>,
// <C-u>, <C-f> and <C-b> move by half a view and a view of lines, and <C-e>
// and <C-y> move the view by lines, the cursor coming onto it when its line
// left. A grid marks the lines its cursor moves between with
// `data-line={index}` (the cursor's row) and its head row with `data-head`,
// both inside the scroller; anything taller under a line (a settings line,
// a field) is revealed by naming it in `target`. A grid wider than its view
// (the reports) also says where the cursor's column is, in `across`.

const ROW_HEIGHT = 32

/** The head row's height: what the sticky column heads cover. */
function headOf(el: HTMLElement): number {
  return el.querySelector<HTMLElement>('[data-head]')?.offsetHeight ?? 0
}

/** Where an element is in the scroller's content. */
function boxOf(
  el: HTMLElement,
  child: Element,
): { top: number; height: number } {
  const r = child.getBoundingClientRect()
  return {
    top: r.top - el.getBoundingClientRect().top + el.scrollTop,
    height: r.height,
  }
}

/** The cursor's lines rendered, where they are. */
function linesOf(el: HTMLElement): Array<LineBox> {
  return [...el.querySelectorAll<HTMLElement>('[data-line]')].map((e) => ({
    index: Number(e.dataset.line),
    ...boxOf(el, e),
  }))
}

export function useGridScroll(
  scrollRef: React.RefObject<HTMLElement | null>,
  {
    line,
    target,
    above = 0,
    scrollTo,
    missing,
    across,
  }: {
    /** The cursor's line (its `data-line`). */
    line: number
    /**
     * A selector for what to show instead of the whole line, when the
     * cursor is on a part of it (a settings line); changing it reveals.
     */
    target?: string | null
    /**
     * What stands over the line and is no line itself (the head of a group
     * it is the first of), in px: shown with it.
     */
    above?: number
    /**
     * How the view is moved, where something else owns it (a virtualizer,
     * which would otherwise take it back to the line it last went to).
     */
    scrollTo?: (top: number) => void
    /**
     * Brings the line into the rendered ones when it is not (a virtualized
     * grid's line far away); it is then shown below the heads.
     */
    missing?: () => void
    /**
     * Where the cursor's column is, shown to the right of the columns that
     * stay in view (`pinned` px); null while it is on one of those.
     */
    across?: { left: number; width: number; pinned: number } | null
  },
): {
  /** Half a view of lines (<C-d>, <C-u>). */
  half: () => number
  /** A view of lines (<C-f>, <C-b>). */
  page: () => number
  /**
   * <C-e> (n > 0) and <C-y> (n < 0): the view moved n lines; the line the
   * cursor goes to because where it is (its line, or the `target` part of
   * it) left the view, else null. It may be the cursor's own line, which
   * moving to leaves the part.
   */
  scrollLines: (n: number) => number | null
} {
  const moves = useRef({ scrollTo, missing })
  useEffect(() => {
    moves.current = { scrollTo, missing }
  })
  const move = (el: HTMLElement, top: number) => {
    if (moves.current.scrollTo) moves.current.scrollTo(top)
    else el.scrollTop = top
  }

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const selector = target ?? `[data-line="${line}"]`
    const show = () => {
      const shown = el.querySelector(selector)
      if (!shown) return false
      const box = boxOf(el, shown)
      const over = target ? 0 : above
      const next = revealTop(el, box.top - over, box.height + over, headOf(el))
      if (Math.abs(next - el.scrollTop) >= 1) move(el, next)
      return true
    }
    if (show() || !moves.current.missing) return
    // Not rendered: brought near, then shown below the heads once it is.
    moves.current.missing()
    const frame = requestAnimationFrame(() => void show())
    return () => cancelAnimationFrame(frame)
    // `move` and the callbacks are read from the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollRef, line, target, above])

  const { left, width, pinned } = across ?? {}
  useEffect(() => {
    const el = scrollRef.current
    if (!el || left === undefined || width === undefined) return
    const next = revealTop(
      { scrollTop: el.scrollLeft, clientHeight: el.clientWidth },
      left,
      width,
      pinned ?? 0,
    )
    if (Math.abs(next - el.scrollLeft) >= 1) el.scrollLeft = next
  }, [scrollRef, left, width, pinned])

  const room = () => {
    const el = scrollRef.current
    return el ? el.clientHeight - headOf(el) : 320
  }
  return {
    half: () => halfView(room(), ROW_HEIGHT),
    page: () => pageView(room(), ROW_HEIGHT),
    scrollLines: (n) => {
      const el = scrollRef.current
      if (!el) return null
      move(el, scrollStep(el, n, ROW_HEIGHT))
      // Where the cursor is: the part of its line it is on, else the line.
      const part = target ? el.querySelector(target) : null
      return keepInView(
        linesOf(el),
        line,
        el,
        headOf(el),
        part ? boxOf(el, part) : undefined,
      )
    },
  }
}
