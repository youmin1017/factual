/** A grid's columns placed side by side after its gutter (ADR-235). */
export interface GridLayout<TColumn extends string> {
  /** Where each column starts, from the grid's left edge. */
  lefts: Record<TColumn, number>
  widths: Record<TColumn, number>
  /** For `grid-template-columns`: the gutter, the columns, the trailing one. */
  template: string
  width: number
}

/**
 * Column positions for a grid `room` pixels wide. With room to spare, what
 * is left over the columns' widths goes to those in `stretch`, by share.
 * With less, the columns in `narrowest` give up their slack in step, and
 * only when all are at their narrowest does the grid scroll sideways: a
 * column the user cannot see is one they do not know is there.
 */
export function gridLayout<TColumn extends string>({
  columns,
  widths,
  narrowest = {},
  stretch = {},
  gutter,
  trailing = 0,
  room,
}: {
  columns: ReadonlyArray<TColumn>
  widths: Record<TColumn, number>
  narrowest?: Partial<Record<TColumn, number>>
  stretch?: Partial<Record<TColumn, number>>
  /** The marks before the first column. */
  gutter: number
  /** A last column that is not one the cursor goes to (a running balance). */
  trailing?: number
  /** The grid's inner width; 0 before it is measured. */
  room: number
}): GridLayout<TColumn> {
  const slackOf = (c: TColumn) => widths[c] - (narrowest[c] ?? widths[c])
  const wanted = columns.reduce((sum, c) => sum + widths[c], gutter + trailing)
  const slack = columns.reduce((sum, c) => sum + slackOf(c), 0)
  const extra = Math.max(0, room - wanted)
  // The share of its slack each column gives up.
  const give =
    room > 0 && room < wanted && slack > 0
      ? Math.min(1, (wanted - room) / slack)
      : 0
  const lefts = {} as Record<TColumn, number>
  const sized = {} as Record<TColumn, number>
  let x = gutter
  for (const c of columns) {
    sized[c] =
      widths[c] +
      Math.floor(extra * (stretch[c] ?? 0)) -
      Math.ceil(slackOf(c) * give)
    lefts[c] = x
    x += sized[c]
  }
  const sizes = [gutter, ...columns.map((c) => sized[c])]
  if (trailing > 0) sizes.push(trailing)
  return {
    lefts,
    widths: sized,
    template: sizes.map((n) => `${n}px`).join(' '),
    width: x + trailing,
  }
}
