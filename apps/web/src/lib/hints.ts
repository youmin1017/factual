import type { Key } from './keymap.ts'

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

// Two keys or more pressed one after the other, unlike `jk` or `hl`, which
// name one key or the other.
const SEQUENCE = /^(?:yy|dd|cc|yyp|ddp|ddkP|g[a-zA-Z]|z[a-zA-Z])$/
const NAMED: Record<string, Key> = {
  Enter: '<CR>',
  Esc: '<Esc>',
  Tab: '<Tab>',
}

/**
 * The keys to press for a hint's key when it is clicked: `:w` runs the
 * command; null for one that names several (`hjkl`, `Alt-j/k`, `[ ]`).
 */
export function hintKeys(key: string): Array<Key> | null {
  if (/^:\S+$/.test(key)) return [...key, '<CR>']
  if (key in NAMED) return [NAMED[key]]
  const ctrl = /^Ctrl-(\w)$/.exec(key)
  if (ctrl) return [`<C-${ctrl[1]}>`]
  if ([...key].length === 1) return [key]
  return SEQUENCE.test(key) ? [...key] : null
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
