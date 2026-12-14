// Writes the index of docs/decisions/README.md from the decision files:
// each ADR's number, title, file and status, the status worked out from
// what later entries say ("supersedes ADR-NNN", "replaces ADR-NNN's …",
// "ends ADR-NNN's …", "ADR-NNN is withdrawn") and from a *(planned)* mark. `--check` only says whether
// the index is up to date (exit 1 when not), for `mise run check`.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(import.meta.dirname, '..', 'docs', 'decisions')
const readme = join(dir, 'README.md')
const START = '<!-- index:start -->'
const END = '<!-- index:end -->'

const entries = []
for (const file of readdirSync(dir).toSorted()) {
  if (!file.endsWith('.md') || file === 'README.md') continue
  for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
    const m = /^- \*\*ADR-(\d+) (.*?)\*\*/.exec(line)
    if (!m) continue
    entries.push({
      n: Number(m[1]),
      title: m[2].replace(/[.。]$/, ''),
      file,
      text: line,
      planned: /^- \*\*[^*]*\*\*\.? ?\*\([^)]*planned/.test(line),
    })
  }
}
entries.sort((a, b) => a.n - b.n)
const seen = new Set()
for (const e of entries) {
  if (seen.has(e.n)) throw new Error(`ADR-${e.n} is in two places`)
  seen.add(e.n)
}

/** What later entries did to each one: [{by, how}]. */
const fate = new Map()
const mark = (n, by, how) => {
  if (n === by) return
  fate.set(n, [...(fate.get(n) ?? []), { by, how }])
}
for (const e of entries) {
  // What follows "supersedes", up to a parenthesis or the end of the
  // sentence: "ADR-047" and "ADR-158, which …" go whole; "ADR-105's …",
  // "the last sentence of ADR-186" and "ADR-107 for the friend's pages"
  // only in part.
  for (const m of e.text.matchAll(
    /(?:supersed\w*|\breplaces(?= ADR-)|\bends(?= ADR-))(.*?)(?=[()]|\. |$)/gi,
  )) {
    const seg = m[1]
    let last = 0
    // Whether the words before the reference leave it whole; "… of ADR-186
    // and ADR-187" carries the words over to the second one.
    let bare = true
    for (const r of seg.matchAll(/ADR-(\d+)(?:\.\.(\d+))?/g)) {
      const before = seg.slice(last, r.index)
      const after = seg.slice(r.index + r[0].length)
      const chained = last > 0 && /^[\s,]*(?:and\s+)?$/.test(before)
      if (!chained) bare = /^\s*$/.test(before)
      last = r.index + r[0].length
      const whole = bare && !/^(?:['’]s|\s+(?:for|about)\b)/.test(after)
      const from = Number(r[1])
      const to = r[2] ? Number(r[2]) : from
      for (let n = from; n <= to; n++) mark(n, e.n, whole ? 'all' : 'part')
    }
  }
  const w = /ADR-(\d+) is withdrawn/.exec(e.text)
  if (w) mark(Number(w[1]), e.n, 'withdrawn')
}

const link = (n) => {
  const e = entries.find((x) => x.n === n)
  return e ? `[ADR-${pad(n)}](${e.file})` : `ADR-${pad(n)}`
}
const pad = (n) => String(n).padStart(3, '0')
const status = (e) => {
  const done = (fate.get(e.n) ?? []).map(({ by, how }) =>
    how === 'all'
      ? `superseded by ${link(by)}`
      : how === 'part'
        ? `partly superseded by ${link(by)}`
        : `withdrawn by ${link(by)}`,
  )
  if (e.planned) done.unshift('planned')
  return done.length > 0 ? done.join('; ') : 'current'
}
const cell = (s) => s.replaceAll('|', '\\|')
const rows = entries.map(
  (e) => `| ${pad(e.n)} | ${cell(e.title)} | [${e.file.replace(/\.md$/, '')}](${e.file}) | ${status(e)} |`,
)
const table = [
  '| ADR | Decision | File | Status |',
  '| --- | --- | --- | --- |',
  ...rows,
].join('\n')

const old = readFileSync(readme, 'utf8')
const a = old.indexOf(START)
const b = old.indexOf(END)
if (a < 0 || b < a) throw new Error(`${readme} has no ${START} … ${END}`)
const next = `${old.slice(0, a + START.length)}\n\n${table}\n\n${old.slice(b)}`
if (process.argv.includes('--check')) {
  if (next !== old) {
    console.error('docs/decisions/README.md is out of date: run mise run adr:index')
    process.exit(1)
  }
} else if (next !== old) {
  writeFileSync(readme, next)
  console.log(`${entries.length} decisions indexed`)
}
