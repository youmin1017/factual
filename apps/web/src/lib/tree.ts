// Tree lines (ADR-197): the strokes that tie lines to the line they belong
// under, worked out by each page's own rule (the budget page's shared
// budgets, the 分帳 page's group members) and drawn by `TreeLines`.

/**
 * One stroke, drawn under the arrow of the line at `depth`: `start` from
 * that arrow down (a line with its own below), `through` top to bottom
 * (passing a line), `tee` top to bottom with a branch to this line, `end`
 * top to middle with a branch.
 */
export interface TreeGuide {
  depth: number
  kind: 'start' | 'through' | 'tee' | 'end'
}
