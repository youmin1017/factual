import { budgetLines, incomeLines, monthTotals } from './budget-month.ts'
import { labelsOf } from './labels.ts'
import {
  amountRange,
  categoriesNamed,
  categoryWord,
  lastDay,
  parseQuery,
  queryWord,
  termText,
} from './query.ts'
import type { Schemas } from './api'
import type { BudgetLine } from './budget-month.ts'
import type { Field, Query, QueryContext, Term } from './query.ts'

// The reports (ADR-195, ADR-238), without React: a report is the register's
// query plus what to show (which report, a line's meaning, a period's
// length), all in the page's address. Here the query becomes the
// specification the server sums, the sums become lines, a line becomes the
// chart over the table, and a cell the query of its transactions. Shared by
// the page and the phone's; tested with plain node (`report.test.ts`).

type Category = Schemas['Category']
export type Report = Schemas['Report']
export type ReportPeriod = Schemas['ReportPeriod']
export type ReportSpec = Schemas['ReportSpec']
export type ReportKind = Schemas['ReportKind']
export type ReportStep = Schemas['ReportStep']
/** What a line of 收支 is; labels are summed from the categories here. */
export type ReportBy = Schemas['ReportBy'] | 'label'

export const reportKinds: Array<{ value: ReportKind; label: string }> = [
  { value: 'activity', label: '收支' },
  { value: 'netWorth', label: '淨值' },
  { value: 'budget', label: '預算與實際' },
]
export const reportBys: Array<{ value: ReportBy; label: string }> = [
  { value: 'category', label: '類別' },
  { value: 'label', label: '標籤' },
  { value: 'payee', label: '收付款對象' },
  { value: 'account', label: '帳戶' },
]
export const reportSteps: Array<{ value: ReportStep; label: string }> = [
  { value: 'month', label: '月' },
  { value: 'quarter', label: '季' },
  { value: 'year', label: '年' },
]
/** The ranges offered, as the query's date word; '' is every record. */
export const reportRanges: Array<{ value: string; label: string }> = [
  { value: 'last6months', label: '近 6 個月' },
  { value: 'last12months', label: '近 12 個月' },
  { value: 'thisyear', label: '今年' },
  { value: 'lastyear', label: '去年' },
  { value: 'last36months', label: '近 3 年' },
  { value: '', label: '全部' },
]

/** What a report opens with: the query is written out, so the range shows. */
export const DEFAULT_QUERY = 'date:last12months'

export interface ReportView {
  report: ReportKind
  by: ReportBy
  step: ReportStep
  /** The register's query (ADR-194); '' counts everything. */
  q: string
}

/** The page's address (`?r=`, `?by=`, `?step=`, `?q=`), what is usual left out. */
export interface ReportSearch {
  r?: ReportKind
  by?: ReportBy
  step?: ReportStep
  q?: string
}

const oneOf = <T extends string>(
  options: Array<{ value: T }>,
  value: unknown,
): T | undefined => options.find((o) => o.value === value)?.value

export function readSearch(search: Record<string, unknown>): ReportSearch {
  return {
    r: oneOf(reportKinds, search.r),
    by: oneOf(reportBys, search.by),
    step: oneOf(reportSteps, search.step),
    q: typeof search.q === 'string' ? search.q.trim() : undefined,
  }
}

export function viewOf(search: ReportSearch): ReportView {
  return {
    report: search.r ?? 'activity',
    by: search.by ?? 'category',
    step: search.step ?? 'month',
    q: search.q ?? DEFAULT_QUERY,
  }
}

export function searchOf(view: ReportView): ReportSearch {
  return {
    r: view.report === 'activity' ? undefined : view.report,
    by: view.by === 'category' ? undefined : view.by,
    step: view.step === 'month' ? undefined : view.step,
    q: view.q === DEFAULT_QUERY ? undefined : view.q,
  }
}

// ---------- the query

/** The words each report can be filtered by. */
const FIELDS: Record<ReportKind, Array<Field>> = {
  activity: [
    'cat',
    'label',
    'kind',
    'acct',
    'payee',
    'note',
    'amt',
    'date',
    'text',
  ],
  netWorth: ['acct', 'date'],
  budget: ['cat', 'label', 'date'],
}

/** The fields the filter bar offers on a report. */
export function reportFields(
  report: ReportKind,
): Array<Exclude<Field, 'text'>> {
  return FIELDS[report].filter((f) => f !== 'text')
}

const lower = (s: string) => s.toLowerCase()

/** The query of a report, checked: its words, and the one range it covers. */
export function readQuery(
  view: Pick<ReportView, 'report' | 'q'>,
  today: Date = new Date(),
): Query | { error: string } {
  const query = parseQuery(view.q, today)
  if ('error' in query) return query
  const fields = FIELDS[view.report]
  const other = query.terms.find((t) => !fields.includes(t.field))
  if (other) {
    const name = reportKinds.find((k) => k.value === view.report)?.label ?? ''
    const can = reportFields(view.report)
      .map((f) => `${f}:`)
      .join('、')
    return {
      error: `「${name}」只能用${fields.includes('text') ? '文字、' : ' '}${can} 篩選（${other.field === 'text' ? `「${other.value}」` : `${other.field}:`} 不行）`,
    }
  }
  const dates = query.terms.filter((t) => t.field === 'date')
  if (dates.length > 1 || dates.some((t) => t.negate))
    return { error: '報表的日期寫一段就好，例如 date:2026-01..2026-06' }
  return query
}

/** The query with its range changed to another date word ('' for every record). */
export function withRange(q: string, word: string): string {
  const query = parseQuery(q)
  const rest =
    'error' in query ? [] : query.terms.filter((t) => t.field !== 'date')
  return [...(word ? [`date:${word}`] : []), ...rest.map(termText)].join(' ')
}

/** The query's date word ('' for none). */
export function rangeOf(q: string): string {
  const query = parseQuery(q)
  if ('error' in query) return ''
  return query.terms.find((t) => t.field === 'date')?.value ?? ''
}

/** The query with only the words another report can be filtered by. */
export function queryFor(report: ReportKind, q: string): string {
  const query = parseQuery(q)
  if ('error' in query) return DEFAULT_QUERY
  return query.terms
    .filter((t) => FIELDS[report].includes(t.field))
    .map(termText)
    .join(' ')
}

function split(
  query: Query,
  field: Field,
): { yes: Array<Term>; no: Array<Term> } {
  const of = query.terms.filter((t) => t.field === field)
  return { yes: of.filter((t) => !t.negate), no: of.filter((t) => t.negate) }
}

const CATEGORY_FIELDS = ['cat', 'label', 'kind'] as const

/** The categories one `cat:`, `label:` or `kind:` word names. */
function named(t: Term, ctx: QueryContext): Set<string> {
  if (t.field === 'cat') return categoriesNamed(t.value, ctx.categories)
  const out = new Set<string>()
  for (const [id, c] of ctx.categories)
    if (
      t.field === 'kind'
        ? c.kind === t.value
        : (ctx.labels?.get(id) ?? []).some((l) => lower(l) === lower(t.value))
    )
      out.add(id)
  return out
}

/**
 * The categories a query counts, as `matcher` has it: words of one field
 * are alternatives, `cat:`, `label:` and `kind:` must hold together; null
 * when it names none. `not` are those a transaction may not have.
 */
export function countedCategories(
  query: Query,
  ctx: QueryContext,
): { only: Set<string> | null; not: Set<string> } {
  const fields = CATEGORY_FIELDS.map((f) => split(query, f))
  const all = (terms: Array<Term>) =>
    new Set(terms.flatMap((t) => [...named(t, ctx)]))
  const asked = fields.filter((f) => f.yes.length > 0).map((f) => all(f.yes))
  return {
    only:
      asked.length > 0
        ? new Set([...asked[0]].filter((id) => asked.every((s) => s.has(id))))
        : null,
    not: all(fields.flatMap((f) => f.no)),
  }
}

/** The accounts an `acct:` word names. */
function accountsNamed(t: Term, ctx: QueryContext): Array<string> {
  return [...ctx.accounts]
    .filter(([, a]) => lower(a.name).includes(lower(t.value)))
    .map(([id]) => id)
}

/** The specification the server sums for a view, or why it cannot be read. */
export function reportSpec(
  view: ReportView,
  ctx: QueryContext,
  today: Date = new Date(),
): ReportSpec | { error: string } {
  const query = readQuery(view, today)
  if ('error' in query) return query
  const dates = query.terms.find((t) => t.field === 'date')?.dates
  const spec: ReportSpec = {
    report: view.report,
    step: view.step,
    ...(dates?.from && { from: dates.from }),
    ...(dates?.to && { to: dates.to }),
  }
  if (view.report !== 'activity') return spec

  const texts = (list: Array<Term>) =>
    list.length > 0 ? list.map((t) => t.value) : undefined
  const ids = (list: Iterable<string>) => {
    const all = [...new Set(list)]
    return all.length > 0 ? all : undefined
  }
  const amounts = (list: Array<Term>) =>
    list.length > 0
      ? list.flatMap(({ amount }) => {
          if (!amount) return []
          const { min, max } = amountRange(amount, ctx.minorUnits)
          return [
            {
              signed: amount.signed,
              ...(min !== null && { min }),
              ...(max !== null && { max }),
            },
          ]
        })
      : undefined
  const { only, not } = countedCategories(query, ctx)
  const accounts = split(query, 'acct')
  const payees = split(query, 'payee')
  const notes = split(query, 'note')
  const words = split(query, 'text')
  const amts = split(query, 'amt')
  return {
    ...spec,
    by: view.by === 'label' ? 'category' : view.by,
    filter: {
      // Given but empty, it counts nothing: the word names nothing here.
      categoryIds: only ? [...only] : undefined,
      notCategoryIds: ids(not),
      accountIds:
        accounts.yes.length > 0
          ? [...new Set(accounts.yes.flatMap((t) => accountsNamed(t, ctx)))]
          : undefined,
      notAccountIds: ids(accounts.no.flatMap((t) => accountsNamed(t, ctx))),
      payees: texts(payees.yes),
      notPayees: texts(payees.no),
      notes: texts(notes.yes),
      notNotes: texts(notes.no),
      words: texts(words.yes),
      notWords: texts(words.no),
      amounts: amounts(amts.yes),
      notAmounts: amounts(amts.no),
    },
  }
}

// ---------- periods

const pad = (n: number) => String(n).padStart(2, '0')

/** The period of a step a day is in, whole. */
export function wholePeriod(step: ReportStep, date: string): ReportPeriod {
  const y = Number(date.slice(0, 4))
  const m = Number(date.slice(5, 7))
  const [a, b] =
    step === 'year'
      ? [1, 12]
      : step === 'quarter'
        ? [Math.floor((m - 1) / 3) * 3 + 1, Math.floor((m - 1) / 3) * 3 + 3]
        : [m, m]
  return {
    from: `${y}-${pad(a)}-01`,
    to: `${y}-${pad(b)}-${pad(lastDay(y, b))}`,
  }
}

function isWhole(step: ReportStep, p: ReportPeriod): boolean {
  const whole = wholePeriod(step, p.from)
  return whole.from === p.from && whole.to === p.to
}

/** A column's head, written as the query's `date:` takes it: 2026-11, 2026Q4, 2026. */
export function periodHead(step: ReportStep, p: ReportPeriod): string {
  const y = p.from.slice(0, 4)
  if (step === 'year') return y
  if (step === 'quarter')
    return `${y}Q${Math.ceil(Number(p.from.slice(5, 7)) / 3)}`
  return p.from.slice(0, 7)
}

/** `2026 年 11 月`, with its days when it is not whole. */
export function periodLabel(step: ReportStep, p: ReportPeriod): string {
  const y = Number(p.from.slice(0, 4))
  const m = Number(p.from.slice(5, 7))
  const name =
    step === 'year'
      ? `${y} 年`
      : step === 'quarter'
        ? `${y} 年第 ${Math.ceil(m / 3)} 季`
        : `${y} 年 ${m} 月`
  if (isWhole(step, p)) return name
  const day = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`
  return `${name}（${day(p.from)} 到 ${day(p.to)}）`
}

/** The date word of a period, or of the days a report covers. */
export function periodDate(step: ReportStep, p: ReportPeriod): string {
  return isWhole(step, p) ? periodHead(step, p) : `${p.from}..${p.to}`
}

// ---------- lines

export type ReportSection =
  | 'income'
  | 'expense'
  | 'assets'
  | 'debts'
  | 'splitting'

export interface ReportLine {
  /** Steady from one range to the next, so a fold and the cursor stay. */
  id: string
  name: string
  /** The category's path; the name of any other line. */
  path: string
  /** 0 for what everything comes to and the headings. */
  depth: number
  /** `net`: what the report comes to; `section`: a heading with its sum. */
  kind: 'net' | 'section' | 'line'
  section: ReportSection | null
  /** The category, payee or account; null for headings and those without one. */
  ref: string | null
  hasChildren: boolean
  /**
   * Per period, as it is shown: income and spending are both positive
   * (a refund makes spending smaller), debts negative; what was left of the
   * allocation in 預算與實際.
   */
  amounts: Array<number>
  /** The sum over the periods; what a balance changed by in 淨值. */
  total: number
  /** Per finished period; null in 淨值 and 預算與實際. */
  average: number | null
  /** Of its heading's total, 0 to 1; null when that says nothing. */
  share: number | null
  /**
   * 預算與實際: what the amounts are the difference of; null for a
   * subcategory sharing its parent's budget, which only has its spending.
   */
  budget: { allocated: Array<number>; spent: Array<number> } | null
  /** Such a subcategory: its amounts are what it spent of its parent's. */
  shares: boolean
}

/** What names the lines. */
export interface ReportNames {
  categories: Array<Category>
  payees: Map<string, string>
  accounts: Array<Schemas['Account']>
}

const sum = (xs: Array<number>) => xs.reduce((a, b) => a + b, 0)
const plus = (a: Array<number>, b: Array<number>) => a.map((x, i) => x + b[i])

const sectionNames: Record<ReportSection, string> = {
  income: '收入',
  expense: '支出',
  assets: '資產',
  debts: '負債',
  splitting: '分帳往來',
}

type Bare = Pick<ReportLine, 'id' | 'name' | 'amounts'> & Partial<ReportLine>

function line(l: Bare): ReportLine {
  return {
    path: l.name,
    depth: 1,
    kind: 'line',
    section: null,
    ref: null,
    hasChildren: false,
    total: sum(l.amounts),
    average: null,
    share: null,
    budget: null,
    shares: false,
    ...l,
  }
}

/**
 * A report's lines: what it comes to, then each heading with its lines, a
 * heading's sum counted from the report itself. With one heading only (a
 * filter for spending), what it comes to is the heading's and is left out.
 */
export function reportLines(
  report: Report,
  view: ReportView,
  names: ReportNames,
  ctx: QueryContext,
  today: Date = new Date(),
): Array<ReportLine> {
  if (report.periods.length === 0) return []
  switch (view.report) {
    case 'activity':
      return activityLines(report, view, names, today)
    case 'netWorth':
      return netWorthLines(report, view, names, ctx)
    case 'budget':
      return againstLines(report, view, names, ctx)
  }
}

/** The periods that are whole and over, whose average means something; every one when none is. */
export function finishedPeriods(
  step: ReportStep,
  periods: Array<ReportPeriod>,
  today: Date,
): Array<number> {
  const now = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
  const all = periods.map((_, i) => i)
  const over = all.filter(
    (i) => periods[i].to < now && isWhole(step, periods[i]),
  )
  return over.length > 0 ? over : all
}

/** Headings with something under them, after what they come to. */
function withNet(
  net: Pick<ReportLine, 'id' | 'name'>,
  sections: Array<Array<ReportLine>>,
): Array<ReportLine> {
  const shown = sections.filter((s) => s.length > 1)
  if (shown.length < 2) return shown.flat()
  const size = shown[0][0].amounts.length
  const amounts = Array.from({ length: size }, (_, i) =>
    sum(
      shown.map(([head]) =>
        head.section === 'expense' ? -head.amounts[i] : head.amounts[i],
      ),
    ),
  )
  return [line({ ...net, amounts, depth: 0, kind: 'net' }), ...shown.flat()]
}

function activityLines(
  report: Report,
  view: ReportView,
  names: ReportNames,
  today: Date,
): Array<ReportLine> {
  const over = finishedPeriods(view.step, report.periods, today)
  const size = report.periods.length
  const section = (kind: 'income' | 'expense'): Array<ReportLine> => {
    const sign = kind === 'income' ? 1 : -1
    const rows = report.rows
      .filter((r) => r.kind === kind)
      // `|| 0`: no minus zero.
      .map((r) => ({ id: r.id, amounts: r.amounts.map((a) => sign * a || 0) }))
    const lines =
      view.by === 'category'
        ? categoryLines(kind, rows, names.categories, size)
        : flatLines(kind, rows, view.by, names)
    const head = line({
      id: `section:${kind}`,
      name: sectionNames[kind],
      depth: 0,
      kind: 'section',
      section: kind,
      hasChildren: lines.length > 0,
      amounts: rows.reduce(
        (all, r) => plus(all, r.amounts),
        Array<number>(size).fill(0),
      ),
    })
    return [head, ...lines].map((l) => ({
      ...l,
      average: Math.round(sum(over.map((i) => l.amounts[i])) / over.length),
      share:
        l !== head && head.total > 0 && l.total > 0
          ? l.total / head.total
          : null,
    }))
  }
  const lines = withNet({ id: 'net', name: '結餘' }, [
    section('income'),
    section('expense'),
  ])
  return lines.map((l) =>
    l.kind === 'net'
      ? {
          ...l,
          average: Math.round(sum(over.map((i) => l.amounts[i])) / over.length),
        }
      : l,
  )
}

/** The category tree, a parent with what is under it added, as the budget page has it. */
function categoryLines(
  kind: 'income' | 'expense',
  rows: Array<{ id?: string; amounts: Array<number> }>,
  categories: Array<Category>,
  size: number,
): Array<ReportLine> {
  const months = Array.from({ length: size }, (_, i) =>
    kind === 'income'
      ? incomeLines(
          categories,
          rows.map((r) => ({ categoryId: r.id ?? '', received: r.amounts[i] })),
          { all: true },
        )
      : budgetLines(
          categories,
          rows.map((r) => ({
            categoryId: r.id ?? '',
            allocated: 0,
            activity: r.amounts[i],
            carried: 0,
          })),
          { all: true },
        ),
  )
  const some = new Set(rows.map((r) => r.id))
  return treeLines(months, kind, some, categories, (ls) =>
    line({
      id: ls[0].id,
      name: ls[0].name,
      amounts: ls.map((l) => l.activity),
    }),
  )
}

/** The lines of each period side by side, those with a row in or under them. */
function treeLines(
  periods: Array<Array<BudgetLine>>,
  section: ReportSection,
  some: Set<string | undefined>,
  categories: Array<Category>,
  make: (line: Array<BudgetLine>) => ReportLine,
): Array<ReportLine> {
  const parents = new Map(categories.map((c) => [c.id, c.parentId ?? null]))
  const shown = new Set<string>()
  const above = new Set<string>()
  for (const id of some)
    for (let at = id ?? null; at && !shown.has(at);) {
      shown.add(at)
      at = parents.get(at) ?? null
      if (at) above.add(at)
    }
  return periods[0].flatMap((first, i) =>
    shown.has(first.id)
      ? [
          {
            ...make(periods.map((p) => p[i])),
            path: first.path,
            depth: first.depth,
            section,
            ref: first.id,
            hasChildren: above.has(first.id),
          },
        ]
      : [],
  )
}

/** Labels, payees or accounts, the largest first; those without one last. */
function flatLines(
  kind: 'income' | 'expense',
  rows: Array<{ id?: string; amounts: Array<number> }>,
  by: Exclude<ReportBy, 'category'>,
  names: ReportNames,
): Array<ReportLine> {
  const none = { label: '沒有標籤', payee: '沒有對象', account: '' }[by]
  const accounts = new Map(names.accounts.map((a) => [a.id, a.name]))
  const found = new Map<string, ReportLine>()
  const add = (
    key: string,
    name: string,
    ref: string | null,
    amounts: Array<number>,
  ) => {
    const before = found.get(key)
    found.set(
      key,
      line({
        id: `${kind}:${by}:${key}`,
        name,
        section: kind,
        ref,
        amounts: before ? plus(before.amounts, amounts) : amounts,
      }),
    )
  }
  for (const r of rows) {
    if (by === 'label') {
      const labels = r.id ? labelsOf(names.categories, r.id) : []
      // A category with several labels counts in each.
      for (const l of labels) add(l, l, l, r.amounts)
      if (labels.length === 0) add('', none, null, r.amounts)
    } else {
      const name = r.id
        ? (by === 'payee' ? names.payees : accounts).get(r.id)
        : undefined
      add(r.id ?? '', name ?? none, r.id ?? null, r.amounts)
    }
  }
  return [...found.values()].toSorted(
    (a, b) =>
      Number(a.ref === null) - Number(b.ref === null) ||
      b.total - a.total ||
      a.name.localeCompare(b.name, 'zh-Hant'),
  )
}

const accountSections: Record<Schemas['AccountKind'], ReportSection> = {
  bank: 'assets',
  cash: 'assets',
  investment: 'assets',
  credit_card: 'debts',
  loan: 'debts',
  friend: 'splitting',
  suspense: 'splitting',
}

function netWorthLines(
  report: Report,
  view: ReportView,
  names: ReportNames,
  ctx: QueryContext,
): Array<ReportLine> {
  const query = readQuery(view)
  const { yes, no } =
    'error' in query ? { yes: [], no: [] } : split(query, 'acct')
  const only = new Set(yes.flatMap((t) => accountsNamed(t, ctx)))
  const not = new Set(no.flatMap((t) => accountsNamed(t, ctx)))
  const rows = new Map(report.rows.map((r) => [r.id, r.amounts]))
  const accounts = names.accounts
    .filter(
      (a) =>
        rows.has(a.id) &&
        (yes.length === 0 || only.has(a.id)) &&
        !not.has(a.id),
    )
    .toSorted((a, b) => a.sortOrder - b.sortOrder)
  const change = (l: ReportLine): ReportLine => ({
    ...l,
    total: (l.amounts.at(-1) ?? 0) - l.amounts[0],
  })
  const section = (of: ReportSection): Array<ReportLine> => {
    const lines = accounts
      .filter((a) => accountSections[a.kind] === of)
      .map((a) =>
        line({
          id: a.id,
          name: a.name,
          section: of,
          ref: a.id,
          amounts: rows.get(a.id) ?? [],
        }),
      )
    if (lines.length === 0) return []
    return [
      line({
        id: `section:${of}`,
        name: sectionNames[of],
        depth: 0,
        kind: 'section',
        section: of,
        hasChildren: true,
        amounts: lines.map((l) => l.amounts).reduce(plus),
      }),
      ...lines,
    ]
  }
  return withNet({ id: 'net', name: '淨值' }, [
    section('assets'),
    section('debts'),
    section('splitting'),
  ]).map(change)
}

/**
 * The category that holds a category's budget: its topmost parent sharing
 * one, else itself (ADR-061).
 */
function envelopeOf(categories: Map<string, Category>, id: string): string {
  let out = id
  for (
    let c = categories.get(id);
    c;
    c = c.parentId ? categories.get(c.parentId) : undefined
  )
    if (c.pooled) out = c.id
  return out
}

/**
 * The categories 預算與實際 counts, null for all of them: an allocation is
 * the whole envelope's, so a query naming a part of one brings all of it,
 * and only one ruled out itself is left out.
 */
function countedEnvelopes(
  query: Query,
  ctx: QueryContext,
  categories: Array<Category>,
): Set<string> | null {
  const { only, not } = countedCategories(query, ctx)
  if (!only && not.size === 0) return null
  const byId = new Map(categories.map((c) => [c.id, c]))
  const envelopes = only && new Set([...only].map((id) => envelopeOf(byId, id)))
  return new Set(
    categories
      .filter((c) => c.kind === 'expense')
      .map((c) => ({ id: c.id, envelope: envelopeOf(byId, c.id) }))
      .filter(
        ({ envelope }) =>
          (!envelopes || envelopes.has(envelope)) && !not.has(envelope),
      )
      .map(({ id }) => id),
  )
}

/** 預算與實際: what the envelopes were allocated against what was spent. */
function againstLines(
  report: Report,
  view: ReportView,
  names: ReportNames,
  ctx: QueryContext,
): Array<ReportLine> {
  const query = readQuery(view)
  const counted =
    'error' in query ? null : countedEnvelopes(query, ctx, names.categories)
  const rows = report.rows.filter((r) => !counted || counted.has(r.id ?? ''))
  if (rows.length === 0) return []
  const periods = report.periods.map((_, i) =>
    budgetLines(
      names.categories,
      rows.map((r) => ({
        categoryId: r.id ?? '',
        allocated: r.allocated?.[i] ?? 0,
        activity: r.amounts[i],
        carried: 0,
      })),
      { all: true },
    ),
  )
  const against = (
    l: Pick<ReportLine, 'id' | 'name'>,
    allocated: Array<number>,
    activity: Array<number>,
    member = false,
  ) => {
    const spent = activity.map((a) => -a || 0)
    return line({
      ...l,
      amounts: member ? spent : allocated.map((a, i) => a - spent[i]),
      budget: member ? null : { allocated, spent },
      shares: member,
    })
  }
  const totals = periods.map(monthTotals)
  return [
    {
      ...against(
        { id: 'section:expense', name: '所有預算' },
        totals.map((t) => t.allocated),
        totals.map((t) => t.activity),
      ),
      depth: 0,
      kind: 'section',
      section: 'expense',
      hasChildren: true,
    },
    ...treeLines(
      periods,
      'expense',
      new Set(rows.map((r) => r.id)),
      names.categories,
      (ls) =>
        against(
          { id: ls[0].id, name: ls[0].name },
          ls.map((l) => l.allocated),
          ls.map((l) => l.activity),
          ls[0].kind === 'member',
        ),
    ),
  ]
}

/**
 * The lines shown: a heading's lines are open until folded, a category's
 * subcategories folded until opened; `toggled` are the lines turned the
 * other way.
 */
export function isOpen(l: ReportLine, toggled: ReadonlySet<string>): boolean {
  return (l.kind === 'section') !== toggled.has(l.id)
}

export function visibleLines(
  lines: Array<ReportLine>,
  toggled: ReadonlySet<string>,
): Array<ReportLine> {
  const out: Array<ReportLine> = []
  /** The depth of the fold the lines are in. */
  let folded: number | null = null
  for (const l of lines) {
    if (folded !== null && l.depth > folded) continue
    folded = l.hasChildren && !isOpen(l, toggled) ? l.depth : null
    out.push(l)
  }
  return out
}

/** The line a line is under, or null. */
export function parentLine(
  lines: Array<ReportLine>,
  id: string,
): ReportLine | null {
  const at = lines.findIndex((l) => l.id === id)
  if (at < 0) return null
  return lines.slice(0, at).findLast((l) => l.depth < lines[at].depth) ?? null
}

// ---------- the columns after the periods, and the page's figures

export type SummaryKey =
  | 'average'
  | 'total'
  | 'share'
  | 'allocated'
  | 'spent'
  | 'used'

export interface SummaryColumn {
  key: SummaryKey
  label: string
  /** How it is worked out. */
  title: string
  /** A share, 0 to 1, rather than an amount. */
  ratio: boolean
}

export function summaryColumns(report: ReportKind): Array<SummaryColumn> {
  switch (report) {
    case 'activity':
      return [
        {
          key: 'average',
          label: '平均',
          title: '每一期平均，只算整期而且已經過完的',
          ratio: false,
        },
        { key: 'total', label: '合計', title: '整段期間加起來', ratio: false },
        {
          key: 'share',
          label: '占比',
          title: '占收入或支出合計的多少',
          ratio: true,
        },
      ]
    case 'netWorth':
      return [
        {
          key: 'total',
          label: '增減',
          title: '最後一期結束時比第一期結束時多多少',
          ratio: false,
        },
      ]
    case 'budget':
      return [
        {
          key: 'allocated',
          label: '分配',
          title: '整段期間分配的',
          ratio: false,
        },
        { key: 'spent', label: '花費', title: '整段期間花掉的', ratio: false },
        { key: 'total', label: '差額', title: '分配減花費', ratio: false },
        { key: 'used', label: '用掉', title: '花費占分配的多少', ratio: true },
      ]
  }
}

/** What a line has in such a column; null when it says nothing there. */
export function summaryValue(l: ReportLine, key: SummaryKey): number | null {
  switch (key) {
    case 'average':
      return l.average
    case 'share':
      return l.share
    case 'total':
      return l.shares ? null : l.total
    case 'allocated':
      return l.budget ? sum(l.budget.allocated) : null
    case 'spent':
      return l.budget ? sum(l.budget.spent) : l.total
    case 'used': {
      if (!l.budget) return null
      const allocated = sum(l.budget.allocated)
      return allocated > 0 ? sum(l.budget.spent) / allocated : null
    }
  }
}

/** `72%`; `<1%` for what is there but rounds to nothing. */
export function percent(ratio: number): string {
  const n = Math.round(ratio * 100)
  return n === 0 && ratio > 0 ? '<1%' : `${n}%`
}

/** What a report comes to, over the page. */
export function reportFigures(
  lines: Array<ReportLine>,
  report: ReportKind,
): Array<{ label: string; title: string; value: number }> {
  const head = (section: ReportSection) =>
    lines.find((l) => l.kind === 'section' && l.section === section)
  const first = lines.at(0)
  if (!first) return []
  switch (report) {
    case 'activity': {
      const income = head('income')
      const expense = head('expense')
      return [
        ...(income
          ? [{ label: '收入', title: '整段期間的收入', value: income.total }]
          : []),
        ...(expense
          ? [{ label: '支出', title: '整段期間的支出', value: expense.total }]
          : []),
        ...(first.kind === 'net'
          ? [{ label: '結餘', title: '收入減支出', value: first.total }]
          : []),
      ]
    }
    case 'netWorth':
      return [
        {
          label: '增減',
          title: '最後一期結束時比第一期結束時多多少',
          value: first.total,
        },
        {
          label: first.name,
          title: '最後一期結束時',
          value: first.amounts.at(-1) ?? 0,
        },
      ]
    case 'budget':
      return [
        {
          label: '分配',
          title: '整段期間分配的',
          value: summaryValue(first, 'allocated') ?? 0,
        },
        {
          label: '花費',
          title: '整段期間花掉的',
          value: summaryValue(first, 'spent') ?? 0,
        },
        { label: '差額', title: '分配減花費', value: first.total },
      ]
  }
}

// ---------- the transactions behind a cell

/**
 * The query of the transactions behind a line in a period (null: every
 * period), and the register it is asked in; a text when there is none.
 * What the report's own query says of the line's kind of thing is replaced
 * by the line, the rest kept.
 */
export function cellQuery(
  l: ReportLine,
  period: ReportPeriod | null,
  view: ReportView,
  periods: Array<ReportPeriod>,
  ctx: QueryContext,
  names: ReportNames,
): { accountId: string; q: string } | string {
  const query = readQuery(view)
  if ('error' in query) return query.error
  const date = `date:${
    period
      ? periodDate(view.step, period)
      : `${periods[0].from}..${periods[periods.length - 1].to}`
  }`
  if (l.kind === 'net')
    return view.report === 'netWorth'
      ? '淨值是所有帳戶的餘額加起來：到一個帳戶那一行看交易'
      : '結餘是收入減支出：到收入、支出或底下的一行看交易'
  if (view.report === 'netWorth')
    return l.ref
      ? { accountId: l.ref, q: date }
      : `${l.name}是底下帳戶的餘額加起來：到一個帳戶那一行看交易`

  const kind = l.section === 'income' ? 'income' : 'expense'
  // 期初餘額 is not in a report, but an income category to the register.
  const opening = names.categories.find(
    (c) => c.systemKey === 'opening_balance',
  )
  const ofKind = [
    `kind:${kind}`,
    ...(kind === 'income' && opening
      ? [`-${queryWord('cat', opening.name)}`]
      : []),
  ]
  /** The line's words, the query's others and the days. */
  const out = (
    words: Array<string>,
    drop: Array<Field>,
    accountId = 'on-budget',
  ) => ({
    accountId,
    q: [
      ...words,
      ...query.terms
        .filter(
          (t) =>
            t.field !== 'date' &&
            // The budget's categories are all named by the words.
            (view.report === 'budget'
              ? false
              : t.negate || !drop.includes(t.field)),
        )
        .map(termText),
      date,
    ].join(' '),
  })

  if (l.kind === 'line' && view.report === 'activity') {
    // An account's own register: its name may be a part of another's.
    if (view.by === 'account' && l.ref)
      return out(ofKind, ['acct', 'kind'], l.ref)
    if (view.by === 'payee') {
      if (!l.ref) return '沒有收付款對象的交易沒辦法用名稱篩選'
      const longer = [...names.payees.values()].filter(
        (name) => name !== l.name && lower(name).includes(lower(l.name)),
      )
      return out(
        [
          queryWord('payee', l.name),
          ...longer.map((name) => `-${queryWord('payee', name)}`),
          ...ofKind,
        ],
        ['payee', 'kind'],
      )
    }
    if (view.by === 'label' && !l.ref)
      return '沒有標籤的類別沒辦法一起篩選：依類別看，再到那一行看交易'
  }

  const byLabel = view.report === 'activity' && view.by === 'label'
  /** What the line itself counts. */
  const own = [...ctx.categories].flatMap(([id, c]) => {
    const holds =
      l.kind === 'section'
        ? c.kind === kind && id !== opening?.id
        : byLabel
          ? c.kind === kind && ctx.labels?.get(id)?.includes(l.name)
          : c.path === l.path || c.path.startsWith(`${l.path}/`)
    return holds ? [id] : []
  })
  const only =
    view.report === 'budget'
      ? countedEnvelopes(query, ctx, names.categories)
      : countedCategories(query, ctx).only
  const words =
    only && own.some((id) => !only.has(id))
      ? // The query keeps only a part of the line: name that part.
        covering(new Set(own.filter((id) => only.has(id))), names, ctx)
      : l.kind === 'section'
        ? ofKind
        : byLabel
          ? [queryWord('label', l.name), ...ofKind]
          : [categoryWord(l.path, ctx.categories)]
  return out(words, [...CATEGORY_FIELDS])
}

/**
 * `cat:` words naming exactly these categories: a parent stands for those
 * under it, and those under it that are not wanted are ruled out.
 */
function covering(
  ids: Set<string>,
  names: ReportNames,
  ctx: QueryContext,
): Array<string> {
  const word = (c: Category) =>
    categoryWord(ctx.categories.get(c.id)?.path ?? c.name, ctx.categories)
  const above = (c: Category) => !!c.parentId && ids.has(c.parentId)
  return [
    ...names.categories.filter((c) => ids.has(c.id) && !above(c)).map(word),
    ...names.categories
      .filter((c) => !ids.has(c.id) && above(c))
      .map((c) => `-${word(c)}`),
  ]
}

// ---------- the chart

/**
 * What a part of a bar is: money coming in or owned, money going out or
 * owed, or spent past the allocation.
 */
export type ChartTone = 'in' | 'out' | 'over'

export interface ChartBar {
  /** Stacked away from zero, positive ones up and negative ones down. */
  parts: Array<{ tone: ChartTone; value: number }>
  /** A line across the bar: what it comes to, or what was allocated. */
  mark: number | null
}

export interface Chart {
  bars: Array<ChartBar>
  /** What the tooltip says of a period, a value each. */
  series: Array<{
    label: string
    tone: ChartTone | 'mark'
    values: Array<number>
  }>
}

/**
 * The chart over the table draws the line the cursor is on: income against
 * spending (or what is owned against what is owed) for what a report comes
 * to, spending against the allocation for a budget, the line's own amounts
 * for any other.
 */
export function chartOf(l: ReportLine, lines: Array<ReportLine>): Chart {
  if (l.kind === 'net') {
    const heads = lines.filter((x) => x.kind === 'section')
    const signed = heads.map((h) =>
      h.section === 'expense' ? h.amounts.map((a) => -a || 0) : h.amounts,
    )
    return {
      bars: l.amounts.map((mark, i) => {
        const values = signed.map((s) => s[i])
        const up = sum(values.filter((v) => v > 0))
        const down = sum(values.filter((v) => v < 0))
        return {
          parts: [
            ...(up ? [{ tone: 'in' as const, value: up }] : []),
            ...(down ? [{ tone: 'out' as const, value: down }] : []),
          ],
          mark,
        }
      }),
      series: [
        ...heads.map((h) => ({
          label: h.name,
          tone:
            h.section === 'income' || h.section === 'assets'
              ? ('in' as const)
              : ('out' as const),
          values: h.amounts,
        })),
        { label: l.name, tone: 'mark' as const, values: l.amounts },
      ],
    }
  }
  if (l.budget) {
    const { allocated, spent } = l.budget
    return {
      bars: spent.map((s, i) => {
        const a = Math.max(0, allocated[i])
        return {
          parts:
            s > a
              ? [
                  ...(a > 0 ? [{ tone: 'out' as const, value: a }] : []),
                  { tone: 'over' as const, value: s - a },
                ]
              : s === 0
                ? []
                : [{ tone: 'out' as const, value: s }],
          mark: allocated[i],
        }
      }),
      series: [
        { label: '花費', tone: 'out', values: spent },
        { label: '分配', tone: 'mark', values: allocated },
      ],
    }
  }
  const tone = (v: number): ChartTone =>
    l.section === 'income'
      ? 'in'
      : l.section === 'expense'
        ? 'out'
        : v >= 0
          ? 'in'
          : 'out'
  return {
    bars: l.amounts.map((v) => ({
      parts: v === 0 ? [] : [{ tone: tone(v), value: v }],
      mark: null,
    })),
    series: [
      {
        // The line's name is over the figures already.
        label:
          l.section === 'income'
            ? '收入'
            : l.section === 'expense'
              ? '花費'
              : '餘額',
        tone: tone(l.amounts.at(-1) ?? 0),
        values: l.amounts,
      },
    ],
  }
}

/**
 * The axis of a chart: from the least to the most with zero always on it,
 * so the bars have all the room, and the round amounts to name along it,
 * as many as fit up to five.
 */
export function chartScale(
  chart: Chart,
  minorUnits: number,
): { low: number; high: number; ticks: Array<number> } {
  let low = 0
  let high = 0
  for (const b of chart.bars) {
    const values = b.parts.map((p) => p.value)
    low = Math.min(low, sum(values.filter((v) => v < 0)), b.mark ?? 0)
    high = Math.max(high, sum(values.filter((v) => v > 0)), b.mark ?? 0)
  }
  if (low === high) return { low, high, ticks: [0] }
  const between = (step: number) => {
    const from = Math.ceil(low / step)
    return Array.from(
      { length: Math.floor(high / step) - from + 1 },
      (_, i) => (from + i) * step || 0,
    )
  }
  // Whole units of the currency at least, so labels need no decimals.
  const least = 10 ** minorUnits
  const start = 10 ** Math.floor(Math.log10((high - low) / 10))
  for (let power = Math.max(least, start); ; power *= 10)
    for (const n of [1, 2, 5]) {
      const ticks = between(n * power)
      if (ticks.length <= 5) return { low, high, ticks }
    }
}

/** An axis label, short: 8,000, 1.5萬, 200萬, 3億. */
export function shortAmount(amount: number, minorUnits: number): string {
  const n = amount / 10 ** minorUnits
  const size = Math.abs(n)
  const of = (unit: number, name: string) =>
    `${Number((n / unit).toFixed(size / unit < 10 ? 1 : 0))}${name}`
  if (size >= 1e8) return of(1e8, '億')
  if (size >= 1e4) return of(1e4, '萬')
  return String(Math.round(n)).replace(/\B(?=(\d{3})+$)/, ',')
}
