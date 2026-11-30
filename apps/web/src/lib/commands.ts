// Completing the `:` command line of the grids. The commands of a page are
// read from its `?` reference (key-help.tsx), so the two never disagree: an
// entry whose keys are `:name` lists a command, `:a :b` two, `:set invite /
// :set noinvite` commands of two words, and what follows a name that is not
// a lowercase word (`:fund 3000`, `:move 500 飲食`, `:approve email 備註`)
// is an example of its arguments. Typing filters them (by prefix, then
// anywhere in the name); Tab cycles through them as Vim's wildmenu does.
// Pure, tested with node.

export interface Command {
  /** What is typed after `:`, e.g. `w`, `set invite`. */
  name: string
  /** An example of the arguments ('' when it takes none). */
  args: string
  /** What it does, from the reference. */
  does: string
}

/** The reference's groups, as key-help.tsx has them. */
export interface CommandSource {
  entries: Array<[keys: string, does: string]>
}

/** Words of a reference that stand for an argument, not a sub-command. */
const PLACEHOLDERS = new Set(['email'])
const NAME = /^[a-z][a-z!]*( [a-z]+)*$/
const KEY = /^(Ctrl|Alt|Shift|Cmd)-/

/** The commands a page's reference lists, each once, in its order. */
export function commandsOf(groups: Array<CommandSource>): Array<Command> {
  const out: Array<Command> = []
  const seen = new Set<string>()
  for (const g of groups) {
    for (const [keys, does] of g.entries) {
      let name: Array<string> | null = null
      let args: Array<string> = []
      const flush = () => {
        const n = name?.join(' ') ?? ''
        if (NAME.test(n) && !seen.has(n)) {
          seen.add(n)
          out.push({ name: n, args: args.join(' '), does })
        }
        name = null
        args = []
      }
      for (const t of keys.split(/\s+/)) {
        if (!t || t === '/') continue
        if (t.startsWith(':')) {
          flush()
          name = t.length > 1 ? [t.slice(1)] : null
        } else if (!name) continue
        else if (KEY.test(t)) flush()
        else if (
          args.length === 0 &&
          /^[a-z]+$/.test(t) &&
          !PLACEHOLDERS.has(t)
        )
          name.push(t)
        else args.push(t)
      }
      flush()
    }
  }
  return out
}

/** The commands for what is typed: all for nothing, then by prefix, then anywhere. */
export function matchCommands(
  commands: Array<Command>,
  typed: string,
): Array<Command> {
  const q = typed.trimStart()
  if (q === '') return commands
  const prefix = commands.filter((c) => c.name.startsWith(q) && c.name !== q)
  const exact = commands.filter((c) => c.name === q)
  // Arguments typed: nothing left to complete.
  if (q.includes(' ') && prefix.length === 0) return []
  const inside = q.includes(' ')
    ? []
    : commands.filter((c) => !c.name.startsWith(q) && c.name.includes(q))
  return [...exact, ...prefix, ...inside]
}

/** What choosing a command puts on the line: its name, and a space when it takes arguments. */
export function completion(c: Command): string {
  return c.args ? `${c.name} ` : c.name
}

/**
 * Tab (step 1) or Shift-Tab (-1) on the line: the options are those of what
 * was typed before cycling began; `pick` is the one shown (-1 for none).
 */
export function cycle(
  options: Array<Command>,
  pick: number,
  step: 1 | -1,
): number {
  const n = options.length
  if (n === 0) return -1
  if (pick < 0) return step > 0 ? 0 : n - 1
  return (pick + step + n) % n
}
