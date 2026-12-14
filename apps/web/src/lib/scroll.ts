// Scrolling the grids (`useGridScroll`): keeping the cursor's line in view
// below the sticky row of column heads, half a view and a view of lines
// (<C-d>, <C-f>), and moving the view by lines as Vim does (<C-e>, <C-y>).
// Positions are in the scroller's content, the head row included; the
// hook measures them. Pure, tested with node.

/** What the grid's scroller says of itself. */
export interface ScrollView {
  scrollTop: number
  clientHeight: number
  scrollHeight: number
}

/** A line the cursor can be on (`data-line`), where it is in the content. */
export interface LineBox {
  index: number
  top: number
  height: number
}

/**
 * The scrollTop that shows a box (`top`, `height`) whole below the head row
 * (`head` px); the one it has when the box shows. A box taller than the
 * view shows its top.
 */
export function revealTop(
  view: Pick<ScrollView, 'scrollTop' | 'clientHeight'>,
  top: number,
  height: number,
  head: number,
): number {
  if (top < view.scrollTop + head) return Math.max(0, top - head)
  if (top + height > view.scrollTop + view.clientHeight)
    return Math.min(top - head, top + height - view.clientHeight)
  return view.scrollTop
}

/**
 * The scrollTop `n` whole lines down (up when negative) from the line
 * nearest the top, as far as the content goes (`<C-e>`, `<C-y>`).
 */
export function scrollStep(
  view: ScrollView,
  n: number,
  rowHeight: number,
): number {
  const most = Math.max(0, view.scrollHeight - view.clientHeight)
  const at = Math.round(view.scrollTop / rowHeight) + n
  return Math.max(0, Math.min(most, at * rowHeight))
}

/**
 * After the view moved: the line the cursor goes to because where it is
 * left the view, the first whole line shown when it went above, the last
 * when below; null when it still shows (or nothing does). Where it is is
 * its line, or `on` when it is on a part of it (a settings line); a line
 * not measured (a virtualized grid's) is placed by its index.
 */
export function keepInView(
  lines: Array<LineBox>,
  cursor: number,
  view: Pick<ScrollView, 'scrollTop' | 'clientHeight'>,
  head: number,
  on?: { top: number; height: number },
): number | null {
  const from = view.scrollTop + head
  const to = view.scrollTop + view.clientHeight
  const whole = (l: LineBox) =>
    l.top >= from - 0.5 && l.top + l.height <= to + 0.5
  const shown = lines.filter(whole).sort((a, b) => a.top - b.top)
  if (shown.length === 0) return null
  const at = on
    ? { index: cursor, ...on }
    : lines.find((l) => l.index === cursor)
  if (at && whole(at)) return null
  const above = at ? at.top < from : cursor < shown[0].index
  return above ? shown[0].index : shown[shown.length - 1].index
}

/** Half a view of lines (`<C-d>`, `<C-u>`), at least one. */
export function halfView(clientHeight: number, rowHeight: number): number {
  return Math.max(1, Math.floor(clientHeight / rowHeight / 2))
}

/** A view of lines (`<C-f>`, `<C-b>`), at least one. */
export function pageView(clientHeight: number, rowHeight: number): number {
  return Math.max(1, Math.floor(clientHeight / rowHeight))
}
