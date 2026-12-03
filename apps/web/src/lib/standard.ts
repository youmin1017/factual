// Standard mode's shared pieces (ADR-155), without React: undo over what
// was saved meanwhile, and messages in its own words. Tested with node.

/** A line of a grid's buffer: its id, the saved copy (null when new), a deletion mark. */
export interface BufferLine {
  id: string
  base: unknown
  deleted: boolean
}

/**
 * An undo or redo step laid over what is saved now, as standard mode saves
 * each change as it is made: the step's lines keep the bases saved since; a
 * line saved and then gone from the step (undoing an addition) is marked
 * deleted; one deleted and saved since, but back in the step (undoing a
 * deletion), is new again.
 */
export function rebaseLines<T extends BufferLine>(
  target: Array<T>,
  now: Array<T>,
): Array<T> {
  const nowById = new Map(now.map((r) => [r.id, r]))
  const kept = new Set(target.map((r) => r.id))
  const out: Array<T> = []
  for (const r of target) {
    const n = nowById.get(r.id)
    if (n) out.push({ ...r, base: n.base })
    else if (!r.deleted) out.push({ ...r, base: null })
  }
  for (const n of now) {
    if (!kept.has(n.id) && n.base) out.push({ ...n, deleted: true })
  }
  return out
}

/** Vim's keys in messages, and what standard mode says instead. */
const PLAIN: Array<[RegExp, string]> = [
  [/（:w 儲存，:e! 放棄）/, ''],
  [/（:w 儲存）/, ''],
  [/(^|[（，、；])u (可以)?復原/g, '$1Ctrl-Z $2復原'],
  [/(^|[（，、；：])p (可以)?/g, '$1Ctrl-V $2'],
  [/先用 yy 或 dd/, '先複製'],
]

/**
 * A message in standard mode's words: its keys for Vim's, and no :w, which
 * it does not need. The `:` commands named stay, as the command line does.
 */
export function plainWords(text: string): string {
  return PLAIN.reduce((t, [from, to]) => t.replace(from, to), text)
}
