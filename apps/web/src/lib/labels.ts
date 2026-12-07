import type { Schemas } from './api'

// Category labels (ADR-164): short names grouping categories across the
// tree (車 over 油錢, 車貸, 車險...), edited as chips on the budget page and
// summed there. Pure, tested with node.

type Category = Schemas['Category']

/** At most this many labels on a category (the server checks it too). */
export const MAX_LABELS = 8
/** At most this many characters in a label. */
export const MAX_LABEL_LENGTH = 32

/** Between labels where they are shown as text: `車・稅`. */
export const LABEL_SEPARATOR = '・'

/** How a category's labels read in its cell. */
export function labelsText(labels: Array<string>): string {
  return labels.join(LABEL_SEPARATOR)
}

/** Why `text` cannot be a label, or null when it can (trimmed first). */
export function labelProblem(text: string): string | null {
  const l = text.trim()
  if (!l) return '標籤不能空白'
  if ([...l].length > MAX_LABEL_LENGTH)
    return `標籤最多 ${MAX_LABEL_LENGTH} 個字`
  if (/[/・、,]/.test(l)) return '標籤不能包含 /、・、頓號或逗號'
  return null
}

/**
 * The labels a category counts in: those of its parents, top first, then
 * its own, each once (a parent's labels count for everything under it).
 */
export function labelsOf(
  categories: Array<Category>,
  id: string,
): Array<string> {
  const byId = new Map(categories.map((c) => [c.id, c]))
  const chain: Array<Category> = []
  const seen = new Set<string>()
  for (
    let c = byId.get(id);
    c && !seen.has(c.id);
    c = c.parentId ? byId.get(c.parentId) : undefined
  ) {
    seen.add(c.id)
    chain.unshift(c)
  }
  return [...new Set(chain.flatMap((c) => c.labels))]
}

/** Labels a category gets from its parents, not its own. */
export function inheritedLabels(
  categories: Array<Category>,
  id: string,
): Array<string> {
  const parentId = categories.find((c) => c.id === id)?.parentId
  return parentId ? labelsOf(categories, parentId) : []
}

/**
 * Every label the categories use, most used first, then by name: what the
 * picker offers.
 */
export function usedLabels(categories: Array<Category>): Array<string> {
  const count = new Map<string, number>()
  for (const c of categories)
    for (const l of c.labels) count.set(l, (count.get(l) ?? 0) + 1)
  return [...count]
    .toSorted(([a, x], [b, y]) => y - x || a.localeCompare(b, 'zh-Hant'))
    .map(([l]) => l)
}

/** The value of the option that adds a label not used yet. */
export const NEW_LABEL = 'new:'

export interface LabelOption {
  /** A label used already, or NEW_LABEL and the one typed. */
  value: string
  label: string
  hint?: string
}

/**
 * What the picker offers for what is typed: labels in use and not picked
 * yet that have it (those starting with it first), and the typed one as a
 * new label when nothing has exactly it.
 */
export function labelOptions(
  used: Array<string>,
  picked: Array<string>,
  query: string,
): Array<LabelOption> {
  const typed = query.trim()
  const q = typed.toLowerCase()
  const options: Array<LabelOption> = used
    .filter((l) => !picked.includes(l))
    .filter((l) => !q || l.toLowerCase().includes(q))
    .toSorted(
      (a, b) =>
        Number(!a.toLowerCase().startsWith(q)) -
        Number(!b.toLowerCase().startsWith(q)),
    )
    .map((l) => ({ value: l, label: l }))
  if (typed && !used.includes(typed) && !picked.includes(typed))
    options.push({
      value: NEW_LABEL + typed,
      label: `新增標籤「${typed}」`,
      hint: labelProblem(typed) ?? undefined,
    })
  return options
}

/**
 * The labels with `value` (an option's, or a label typed) added at the
 * end; a message when it cannot be.
 */
export function takeLabel(
  picked: Array<string>,
  value: string,
): Array<string> | string {
  const label = (
    value.startsWith(NEW_LABEL) ? value.slice(NEW_LABEL.length) : value
  ).trim()
  const problem = labelProblem(label)
  if (problem) return problem
  if (picked.includes(label)) return `已經有「${label}」`
  if (picked.length >= MAX_LABELS) return `一個類別最多 ${MAX_LABELS} 個標籤`
  return [...picked, label]
}

/** Whether two lists of labels are the same, in order. */
export function sameLabels(a: Array<string>, b: Array<string>): boolean {
  return a.length === b.length && a.every((l, i) => l === b[i])
}
