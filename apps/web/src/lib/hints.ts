export interface Hint {
  /** The key or command it starts with, if any. */
  key: string
  text: string
}

// Keys (`hjkl`, `Alt-j/k`, `Enter`, `?`, `/`), commands (`:w`) and pairs of
// them (`[ ]`, `j k`), up to the first word that is not one.
const KEYS = /^((?:[!-~]+ )*[!-~]+)(?: (?=[^!-~])|$)(.*)$/su

/** The parts of a grid's hint line, each split into its key and its words. */
export function splitHints(line: string): Array<Hint> {
  return line.split(' · ').map((part) => {
    const m = KEYS.exec(part)
    // A part of figures only (`3 筆`) is not a key.
    if (!m || /^[\d,.+-]+$/.test(m[1])) return { key: '', text: part }
    return { key: m[1], text: m[2] }
  })
}

/**
 * The keys of an entry of the `?` reference (`j k`, `:w :q`), or the one
 * command it is (`:move 500 飲食`); null when it is words, not keys.
 */
export function keyParts(keys: string): Array<string> | null {
  const parts = keys.split(' ').filter(Boolean)
  if (keys.startsWith(':') && !parts.every((p) => p.startsWith(':')))
    return [keys]
  return parts.every((p) => /^[!-~]+$/.test(p)) ? parts : null
}
