import type { Transaction } from './register'

// The query language of the register's filter (ADR-194), after hledger's
// queries, in English (field names and date words; values are the
// budget's own names): words separated by spaces, each `field:value` or free text,
// `"…"` keeping spaces in a value, `-` (or `not:`) in front of a word
// negating it. Words of one field are alternatives (`cat:飲食 cat:交通`),
// words of different fields must all hold, free words must all be found.
// Fields that look at entries (`cat`, `acct`, `amt`, `label`) are held by
// one entry together; the others look at the transaction. Pure, tested
// with node; the reports read the same queries (`report.ts`).
//
//   cat:飲食          the category, a path or a name, with what is under it;
//                     cat:/其他 only the one at the top, not 飲食/其他
//   label:車          categories with the label, a parent's counting below it
//   kind:expense      categories of a kind: expense or income
//   acct:台新         an account, by name
//   payee:全聯        the payee
//   note:晚餐         the note, or a split's memo
//   date:2026-11      a day, month, quarter (2026Q3) or year, a range of
//                     them (2026-01..2026-03, 2026-11.., ..2026-03; the end
//                     included), or today yesterday thismonth lastmonth
//                     thisyear lastyear last6months last12months (any
//                     number, this month the last of them)
//   amt:>500          the amount: >, >=, <, <=, = (default); a number with
//                     its sign compares the signed amount, without one the
//                     size (hledger's rule)
//   inv:XY12345678    an e-invoice number, or a part of one (ADR-209,
//                     ADR-217); inv:none without one, inv:any with any
//   is:review         a state: waiting for review (待確認, ADR-221); on the
//                     發票 page an invoice's: is:todo, is:done… (ADR-230)

export type Field =
  | 'cat'
  | 'label'
  | 'kind'
  | 'acct'
  | 'payee'
  | 'note'
  | 'date'
  | 'amt'
  | 'inv'
  | 'is'
  | 'text'

/** A range of days, both ends included, ISO dates; null for open. */
export interface DateRange {
  from: string | null
  to: string | null
}

export interface AmountTest {
  op: '<' | '<=' | '>' | '>=' | '='
  /** In major units, as typed. */
  value: number
  /** Whether the signed amount is compared, rather than its size. */
  signed: boolean
}

export interface Term {
  field: Field
  negate: boolean
  /** The value as typed, without quotes. */
  value: string
  dates?: DateRange
  amount?: AmountTest
}

export interface Query {
  terms: Array<Term>
}

/** The names a field may be written with; the first is how it is shown. */
const FIELD_NAMES: Record<Exclude<Field, 'text'>, Array<string>> = {
  cat: ['cat', 'category'],
  label: ['label', 'tag'],
  kind: ['kind'],
  acct: ['acct', 'account'],
  payee: ['payee'],
  note: ['note', 'memo', 'desc'],
  date: ['date'],
  amt: ['amt', 'amount'],
  inv: ['inv', 'invoice'],
  is: ['is'],
}

/** A state `is:` takes, with what it means. */
export type QueryState = [state: string, hint: string]

/** The states `is:` takes for transactions (the register's). */
export const TRANSACTION_STATES: Array<QueryState> = [['review', '待確認']]

/** The states `is:` takes for invoices (the 發票 page's, ADR-230). */
export const INVOICE_STATES: Array<QueryState> = [
  ['todo', '待處理：未記錄或有相符交易'],
  ['unrecorded', '未記錄'],
  ['suggested', '有相符交易'],
  ['done', '已記錄（這個或其他帳本）'],
  ['ignored', '已忽略'],
]

/** The states `is:` takes for the phone's notifications (ADR-243). */
export const PHONE_STATES: Array<QueryState> = [
  ['todo', '待記帳'],
  ['done', '已記帳'],
  ['deleted', '已刪除的（平常不顯示）'],
]

const fieldOf = new Map<string, Exclude<Field, 'text'>>(
  Object.entries(FIELD_NAMES).flatMap(([f, names]) =>
    names.map((n) => [n, f as Exclude<Field, 'text'>]),
  ),
)

/** Fields held by an entry rather than by the transaction. */
const ENTRY_FIELDS = new Set<Field>(['cat', 'label', 'kind', 'acct', 'amt'])

/**
 * The words of a query: split at spaces (the full-width one too) outside
 * double quotes, which are taken out.
 */
export function words(text: string): Array<string> {
  const out: Array<string> = []
  let word = ''
  let quoted = false
  let any = false
  for (const ch of text) {
    if (ch === '"') {
      quoted = !quoted
      any = true
    } else if (!quoted && /\s/.test(ch)) {
      if (any) out.push(word)
      word = ''
      any = false
    } else {
      word += ch
      any = true
    }
  }
  if (any) out.push(word)
  return out
}

/**
 * Reads a query; an empty text is an empty query (everything). Relative
 * dates (`thismonth`) are read against `today`; `is:` takes `states`
 * (the transactions' unless said).
 */
export function parseQuery(
  text: string,
  today: Date = new Date(),
  states: Array<QueryState> = TRANSACTION_STATES,
): Query | { error: string } {
  const terms: Array<Term> = []
  for (const raw of words(text)) {
    let word = raw
    let negate = false
    if (word.startsWith('not:')) {
      negate = true
      word = word.slice(4)
    } else if (word.length > 1 && (word[0] === '-' || word[0] === '－')) {
      negate = true
      word = word.slice(1)
    }
    const m = /^([^:]+):(.*)$/.exec(word)
    const field = m ? fieldOf.get(m[1].toLowerCase()) : undefined
    if (!m || !field) {
      if (word) terms.push({ field: 'text', negate, value: word })
      continue
    }
    const value = m[2].trim()
    if (!value) return { error: `${m[1]}: 後面要寫${fieldLabel[field]}` }
    const term: Term = { field, negate, value }
    if (field === 'is') {
      term.value = value.toLowerCase()
      if (!states.some(([st]) => st === term.value))
        return {
          error: `看不懂的狀態：${value}（${states.map(([st, hint]) => `is:${st} 是${hint.split('：')[0]}`).join('、')}）`,
        }
    } else if (field === 'kind') {
      term.value = value.toLowerCase()
      if (term.value !== 'expense' && term.value !== 'income')
        return {
          error: `看不懂的類別種類：${value}（kind:expense 或 kind:income）`,
        }
    } else if (field === 'date') {
      const dates = parseDates(value, today)
      if (!dates)
        return {
          error: `看不懂的日期：${value}（例如 2026-11、2026Q3、2026-01..2026-03、thismonth）`,
        }
      term.dates = dates
    } else if (field === 'amt') {
      const amount = parseAmountTest(value)
      if (!amount)
        return {
          error: `看不懂的金額：${value}（例如 amt:>500、amt:<=1000、amt:-200）`,
        }
      term.amount = amount
    }
    terms.push(term)
  }
  return { terms }
}

const fieldLabel: Record<Exclude<Field, 'text'>, string> = {
  cat: '類別',
  label: '標籤',
  kind: '類別種類',
  acct: '帳戶',
  payee: '收付款對象',
  note: '備註',
  date: '日期',
  amt: '金額',
  inv: '發票號碼',
  is: '狀態',
}

/** `cat:"飲食/外 食"`: a query word, quoted when it has to be. */
export function queryWord(
  field: Exclude<Field, 'text'>,
  value: string,
): string {
  return `${field}:${/[\s"]/.test(value) || value === '' ? `"${value.replaceAll('"', '')}"` : value}`
}

/** A term written as a query has it, quoted when it has to be. */
export function termText(t: Term): string {
  const word =
    t.field === 'text'
      ? /\s/.test(t.value)
        ? `"${t.value}"`
        : t.value
      : queryWord(t.field, t.value)
  return t.negate ? `-${word}` : word
}

// ---------- dates

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function iso(y: number, m: number, d: number): string {
  return `${y}-${pad(m)}-${pad(d)}`
}

/** The last day of a month (1-12). */
export function lastDay(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** One period: a day, a month, a quarter, a year or a word for one. */
function period(text: string, today: Date): DateRange | null {
  const y0 = today.getFullYear()
  const m0 = today.getMonth() + 1
  const d0 = today.getDate()
  const month = (y: number, m: number): DateRange => ({
    from: iso(y, m, 1),
    to: iso(y, m, lastDay(y, m)),
  })
  const day = (offset: number): DateRange => {
    const d = new Date(y0, m0 - 1, d0 + offset)
    const s = iso(d.getFullYear(), d.getMonth() + 1, d.getDate())
    return { from: s, to: s }
  }
  switch (text.toLowerCase()) {
    case 'today':
      return day(0)
    case 'yesterday':
      return day(-1)
    case 'thismonth':
      return month(y0, m0)
    case 'lastmonth':
      return m0 === 1 ? month(y0 - 1, 12) : month(y0, m0 - 1)
    case 'thisyear':
      return { from: iso(y0, 1, 1), to: iso(y0, 12, 31) }
    case 'lastyear':
      return { from: iso(y0 - 1, 1, 1), to: iso(y0 - 1, 12, 31) }
  }
  let m = /^last(\d{1,3})months$/i.exec(text)
  if (m) {
    const n = Number(m[1])
    if (n < 1) return null
    const first = new Date(y0, m0 - n, 1)
    return {
      from: iso(first.getFullYear(), first.getMonth() + 1, 1),
      to: iso(y0, m0, lastDay(y0, m0)),
    }
  }
  m = /^(\d{4})$/.exec(text)
  if (m) {
    const y = Number(m[1])
    return { from: iso(y, 1, 1), to: iso(y, 12, 31) }
  }
  m = /^(\d{4})-?[qQ]([1-4])$/.exec(text)
  if (m) {
    const y = Number(m[1])
    const q = Number(m[2])
    return {
      from: iso(y, q * 3 - 2, 1),
      to: iso(y, q * 3, lastDay(y, q * 3)),
    }
  }
  m = /^(\d{4})[-/](\d{1,2})$/.exec(text)
  if (m) {
    const mm = Number(m[2])
    return mm >= 1 && mm <= 12 ? month(Number(m[1]), mm) : null
  }
  m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text)
  if (m) {
    const [y, mm, dd] = [Number(m[1]), Number(m[2]), Number(m[3])]
    if (mm < 1 || mm > 12 || dd < 1 || dd > lastDay(y, mm)) return null
    const s = iso(y, mm, dd)
    return { from: s, to: s }
  }
  return null
}

/** A period, or a range `A..B` of them with either end left open. */
export function parseDates(text: string, today: Date): DateRange | null {
  const dots = text.indexOf('..')
  if (dots < 0) return period(text, today)
  const a = text.slice(0, dots)
  const b = text.slice(dots + 2)
  if (!a && !b) return null
  const from = a ? period(a, today) : { from: null, to: null }
  const to = b ? period(b, today) : { from: null, to: null }
  if (!from || !to) return null
  const range = { from: from.from, to: to.to }
  return range.from && range.to && range.from > range.to ? null : range
}

// ---------- amounts

export function parseAmountTest(text: string): AmountTest | null {
  const m = /^(>=|<=|>|<|=)?\s*([+-])?(\d+(?:\.\d+)?)$/.exec(
    text.replaceAll(',', ''),
  )
  if (!m) return null
  const [, op = '=', sign = '', digits] = m as Array<string | undefined>
  const n = Number(digits)
  return {
    op: op as AmountTest['op'],
    value: sign === '-' ? -n : n,
    signed: sign !== '' || n === 0,
  }
}

/**
 * The amounts in minor units a test holds for, both ends included; null
 * for an open end.
 */
export function amountRange(
  t: AmountTest,
  minorUnits: number,
): { min: number | null; max: number | null } {
  const value = Math.round(t.value * 10 ** minorUnits)
  switch (t.op) {
    case '<':
      return { min: null, max: value - 1 }
    case '<=':
      return { min: null, max: value }
    case '>':
      return { min: value + 1, max: null }
    case '>=':
      return { min: value, max: null }
    case '=':
      return { min: value, max: value }
  }
}

function amountHolds(
  t: AmountTest,
  minor: number,
  minorUnits: number,
): boolean {
  const { min, max } = amountRange(t, minorUnits)
  const a = t.signed ? minor : Math.abs(minor)
  return (min === null || a >= min) && (max === null || a <= max)
}

// ---------- matching

/** What a query needs to know of the budget. */
export interface QueryContext {
  categories: Map<
    string,
    { path: string; name: string; kind?: 'expense' | 'income' }
  >
  /** Each category's labels, its parents' included (`labelsOf`). */
  labels?: Map<string, Array<string>>
  accounts: Map<string, { name: string }>
  minorUnits: number
}

type Entry = Transaction['entries'][number]

/** A query read against a budget: tests for transactions and entries. */
export interface Matcher {
  /** Whether a transaction is in the query. */
  transaction: (tx: Transaction) => boolean
  /**
   * Whether an entry is what the query counts: held by the entry fields'
   * words (every entry when there are none).
   */
  entry: (e: Entry) => boolean
  /** Whether the query has any words. */
  empty: boolean
}

const lower = (s: string) => s.toLowerCase()

/**
 * The categories `value` names: a category whose path or name it is, with
 * everything under it; else every category whose path has it in it. With a
 * `/` before it, the whole path only.
 */
export function categoriesNamed(
  value: string,
  categories: QueryContext['categories'],
): Set<string> {
  const whole = value.startsWith('/')
  const v = lower(value).replace(/^\/|\/+$/g, '')
  const roots = [...categories.values()].filter(
    (c) => lower(c.path) === v || (!whole && lower(c.name) === v),
  )
  const out = new Set<string>()
  if (roots.length > 0) {
    const prefixes = roots.map((c) => lower(c.path))
    for (const [id, c] of categories) {
      const p = lower(c.path)
      if (prefixes.some((r) => p === r || p.startsWith(`${r}/`))) out.add(id)
    }
    return out
  }
  if (whole) return out
  for (const [id, c] of categories) if (lower(c.path).includes(v)) out.add(id)
  return out
}

/**
 * The word for one category and what is under it, by its path; with a `/`
 * when another category is called the same (其他 and 飲食/其他).
 */
export function categoryWord(
  path: string,
  categories: QueryContext['categories'],
): string {
  const p = lower(path)
  const other = [...categories.values()].some(
    (c) => lower(c.name) === p && lower(c.path) !== p,
  )
  return queryWord('cat', other ? `/${path}` : path)
}

export function matcher(query: Query, ctx: QueryContext): Matcher {
  const byField = new Map<Field, { yes: Array<Term>; no: Array<Term> }>()
  for (const t of query.terms) {
    const g = byField.get(t.field) ?? { yes: [], no: [] }
    ;(t.negate ? g.no : g.yes).push(t)
    byField.set(t.field, g)
  }
  const catSets = new Map<Term, Set<string>>()
  for (const t of query.terms)
    if (t.field === 'cat')
      catSets.set(t, categoriesNamed(t.value, ctx.categories))

  const has = (text: string | null | undefined, v: string) =>
    !!text && lower(text).includes(lower(v))

  /** Whether one word holds for an entry. */
  const entryHolds = (t: Term, e: Entry): boolean => {
    switch (t.field) {
      case 'cat':
        return e.categoryId !== null && !!catSets.get(t)?.has(e.categoryId)
      case 'kind':
        return (
          e.categoryId !== null &&
          ctx.categories.get(e.categoryId)?.kind === t.value
        )
      case 'label': {
        if (!e.categoryId) return false
        const ls = ctx.labels?.get(e.categoryId) ?? []
        return ls.some((l) => lower(l) === lower(t.value))
      }
      case 'acct': {
        const name = ctx.accounts.get(e.accountId)?.name ?? ''
        return lower(name) === lower(t.value) || has(name, t.value)
      }
      case 'amt':
        return !!t.amount && amountHolds(t.amount, e.amount, ctx.minorUnits)
      default:
        return false
    }
  }

  /** Whether one word holds for the transaction itself. */
  const txHolds = (t: Term, tx: Transaction): boolean => {
    switch (t.field) {
      case 'payee':
        return has(tx.payeeName, t.value)
      case 'note':
        return (
          has(tx.note, t.value) || tx.entries.some((e) => has(e.memo, t.value))
        )
      case 'is':
        return t.value === 'review' && tx.needsReview
      case 'date': {
        const r = t.dates
        if (!r) return false
        return (!r.from || tx.date >= r.from) && (!r.to || tx.date <= r.to)
      }
      case 'inv': {
        const v = lower(t.value)
        if (v === 'none') return tx.invoiceNumbers.length === 0
        if (v === 'any') return tx.invoiceNumbers.length > 0
        const part = t.value.replace(/[\s-]+/g, '')
        return tx.invoiceNumbers.some((n) => has(n, part))
      }
      case 'text':
        return (
          has(tx.payeeName, t.value) ||
          has(tx.note, t.value) ||
          tx.invoiceNumbers.some((n) => has(n, t.value)) ||
          tx.entries.some(
            (e) =>
              has(e.memo, t.value) ||
              has(ctx.accounts.get(e.accountId)?.name, t.value) ||
              (e.categoryId !== null &&
                has(ctx.categories.get(e.categoryId)?.path, t.value)),
          )
        )
      default:
        return false
    }
  }

  const entryFields = [...byField.entries()].filter(([f]) =>
    ENTRY_FIELDS.has(f),
  )
  const txFields = [...byField.entries()].filter(([f]) => !ENTRY_FIELDS.has(f))

  /** An entry the entry fields' words all hold for. */
  const entry = (e: Entry): boolean =>
    entryFields.every(
      ([, g]) =>
        (g.yes.length === 0 || g.yes.some((t) => entryHolds(t, e))) &&
        g.no.every((t) => !entryHolds(t, e)),
    )

  const transaction = (tx: Transaction): boolean => {
    for (const [f, g] of txFields) {
      // Free words must all be found; a field's words are alternatives.
      const yes =
        f === 'text'
          ? g.yes.every((t) => txHolds(t, tx))
          : g.yes.length === 0 || g.yes.some((t) => txHolds(t, tx))
      if (!yes || g.no.some((t) => txHolds(t, tx))) return false
    }
    if (entryFields.length === 0) return true
    // A negated entry word keeps out transactions with any such entry
    // (`-cat:轉帳`: no entry in it), the others need one entry holding
    // them all together.
    const positive = entryFields.some(([, g]) => g.yes.length > 0)
    for (const [, g] of entryFields)
      for (const t of g.no)
        if (tx.entries.some((e) => entryHolds(t, e))) return false
    if (!positive) return true
    return tx.entries.some((e) =>
      entryFields.every(
        ([, g]) => g.yes.length === 0 || g.yes.some((t) => entryHolds(t, e)),
      ),
    )
  }

  return { transaction, entry, empty: query.terms.length === 0 }
}

/**
 * How the terms of a list's query combine, as they do for transactions:
 * words of one field are alternatives, free words must all be found, and
 * none of the negated ones may.
 */
function termsHold(query: Query, holds: (t: Term) => boolean): boolean {
  const fields = new Set(query.terms.map((t) => t.field))
  return [...fields].every((field) => {
    const yes = query.terms.filter((t) => t.field === field && !t.negate)
    const no = query.terms.filter((t) => t.field === field && t.negate)
    const ok =
      field === 'text' ? yes.every(holds) : yes.length === 0 || yes.some(holds)
    return ok && !no.some(holds)
  })
}

/** What a payee is found by on the 收付款對象 page. */
export interface PayeeFacts {
  name: string
  /** The companies learned for it (ADR-215). */
  sellers: Array<{ taxId: string; name: string }>
  lastCategoryId: string | null
}

/** The fields a payee is filtered by; free words are its name or a company's. */
const PAYEE_FIELDS: ReadonlySet<Field> = new Set(['text', 'payee', 'cat'])

/**
 * A query read against payees (the 收付款對象 page's `/`): free words are
 * found in the name, a company's name or the start of its tax ID, `payee:`
 * in the name, `cat:` the category it was last recorded in. Words of one
 * field are alternatives, free words must all be found, as for
 * transactions.
 */
export function payeeMatcher(
  query: Query,
  categories: QueryContext['categories'],
): ((p: PayeeFacts) => boolean) | { error: string } {
  const other = query.terms.find((t) => !PAYEE_FIELDS.has(t.field))
  if (other)
    return {
      error: `收付款對象只能用文字、payee: 和 cat: 篩選（${other.field}: 不行）`,
    }
  const catSets = new Map<Term, Set<string>>()
  for (const t of query.terms)
    if (t.field === 'cat') catSets.set(t, categoriesNamed(t.value, categories))
  const has = (text: string, v: string) => lower(text).includes(lower(v))
  const holds = (t: Term, p: PayeeFacts): boolean => {
    switch (t.field) {
      case 'payee':
        return has(p.name, t.value)
      case 'cat':
        return (
          p.lastCategoryId !== null && !!catSets.get(t)?.has(p.lastCategoryId)
        )
      default:
        return (
          has(p.name, t.value) ||
          p.sellers.some(
            (s) =>
              has(s.name, t.value) ||
              (/^\d+$/.test(t.value) && s.taxId.startsWith(t.value)),
          )
        )
    }
  }
  return (p) => termsHold(query, (t) => holds(t, p))
}

/** What an invoice is found by on the 發票 page (ADR-230). */
export interface InvoiceFacts {
  number: string
  /** The invoice's day, ISO. */
  date: string
  amount: number
  /** What the line calls the seller (品牌), and the transaction's payee. */
  brands: Array<string>
  sellerName: string
  sellerTaxId: string
  /** Its items, as the 品項 column shows them. */
  items: string
  /** The carrier, as the 載具 column shows it. */
  carrier: string
  status: 'unrecorded' | 'suggested' | 'recorded' | 'elsewhere' | 'dismissed'
  /** The account and category its line shows (the transaction's, or the new one's). */
  accountId: string | null
  categoryId: string | null
}

/** The fields an invoice is filtered by. */
const INVOICE_FIELDS: ReadonlySet<Field> = new Set([
  'text',
  'payee',
  'cat',
  'acct',
  'note',
  'date',
  'amt',
  'inv',
  'is',
])

/**
 * A query read against invoices (the 發票 page's `/`, ADR-230): free words
 * are found in the brand, the company's name, the start of its tax ID, the
 * items, the number or the carrier; `payee:` the brand, `note:` the items,
 * `cat:` and `acct:` what the line shows, `date:`, `amt:` (an invoice is
 * spending: a signed amount is negative), `inv:` the number and `is:` its
 * state (todo, unrecorded, suggested, done, ignored). Words of one field
 * are alternatives, free words must all be found, as for transactions.
 */
export function invoiceMatcher(
  query: Query,
  ctx: Pick<QueryContext, 'categories' | 'accounts' | 'minorUnits'>,
): ((f: InvoiceFacts) => boolean) | { error: string } {
  const other = query.terms.find((t) => !INVOICE_FIELDS.has(t.field))
  if (other)
    return {
      error: `發票不能用 ${other.field}: 篩選（可以用文字、payee: cat: acct: note: date: amt: inv: is:）`,
    }
  const catSets = new Map<Term, Set<string>>()
  for (const t of query.terms)
    if (t.field === 'cat')
      catSets.set(t, categoriesNamed(t.value, ctx.categories))
  const has = (text: string | null | undefined, v: string) =>
    !!text && lower(text).includes(lower(v))
  const holds = (t: Term, f: InvoiceFacts): boolean => {
    switch (t.field) {
      case 'payee':
        return f.brands.some((b) => has(b, t.value))
      case 'note':
        return has(f.items, t.value)
      case 'cat':
        return f.categoryId !== null && !!catSets.get(t)?.has(f.categoryId)
      case 'acct': {
        const name = f.accountId ? ctx.accounts.get(f.accountId)?.name : ''
        return has(name, t.value)
      }
      case 'date': {
        const r = t.dates
        return !!r && (!r.from || f.date >= r.from) && (!r.to || f.date <= r.to)
      }
      case 'amt':
        return !!t.amount && amountHolds(t.amount, -f.amount, ctx.minorUnits)
      case 'inv':
        return has(f.number, t.value.replace(/[\s-]+/g, ''))
      case 'is':
        switch (t.value) {
          case 'todo':
            return f.status === 'unrecorded' || f.status === 'suggested'
          case 'done':
            return f.status === 'recorded' || f.status === 'elsewhere'
          case 'ignored':
            return f.status === 'dismissed'
          default:
            return f.status === t.value
        }
      default:
        return (
          f.brands.some((b) => has(b, t.value)) ||
          has(f.sellerName, t.value) ||
          (/^\d+$/.test(t.value) && f.sellerTaxId.startsWith(t.value)) ||
          has(f.items, t.value) ||
          has(f.number, t.value) ||
          has(f.carrier, t.value)
        )
    }
  }
  return (f) => termsHold(query, (t) => holds(t, f))
}

/** What a phone's notification is found by on the 手機通知 page (ADR-243). */
export interface PhoneFacts {
  /** Its app, title and text, and the payee it was recorded with. */
  texts: Array<string>
  /** The day it came, on the user's clock, ISO. */
  date: string
  status: 'waiting' | 'recorded' | 'dismissed'
}

/** The fields a notification is filtered by. */
const PHONE_FIELDS: ReadonlySet<Field> = new Set(['text', 'date', 'is'])

const phoneState: Record<string, PhoneFacts['status']> = {
  todo: 'waiting',
  done: 'recorded',
  deleted: 'dismissed',
}

/**
 * A query read against the phone's notifications (the 手機通知 page's `/`):
 * free words are found in the app, the title, the text or the payee it was
 * recorded with, `date:` the day it came, `is:` where it stands. The
 * deleted are found only by a query that asks for them (`is:deleted`), so
 * an empty one is what the page shows by itself (ADR-244).
 */
export function phoneMatcher(
  query: Query,
): ((f: PhoneFacts) => boolean) | { error: string } {
  const other = query.terms.find((t) => !PHONE_FIELDS.has(t.field))
  if (other)
    return {
      error: `手機通知只能用文字、date: 和 is: 篩選（${other.field}: 不行）`,
    }
  const holds = (t: Term, f: PhoneFacts): boolean => {
    switch (t.field) {
      case 'date': {
        const r = t.dates
        return !!r && (!r.from || f.date >= r.from) && (!r.to || f.date <= r.to)
      }
      case 'is':
        return f.status === phoneState[t.value]
      default:
        return f.texts.some((x) => lower(x).includes(lower(t.value)))
    }
  }
  const deleted = query.terms.some(
    (t) => t.field === 'is' && !t.negate && phoneState[t.value] === 'dismissed',
  )
  return (f) =>
    (deleted || f.status !== 'dismissed') &&
    termsHold(query, (t) => holds(t, f))
}

/**
 * What the transactions in the query add up to on the accounts shown:
 * their entries there that the query counts (a category's spending with
 * `cat:`, as the budget page's 活動 has it; every entry without entry
 * words, so a transfer between two accounts shown nets out).
 */
export function matchedTotal(
  m: Matcher,
  transactions: Array<Transaction>,
  shown: ReadonlySet<string>,
): { count: number; total: number } {
  let count = 0
  let total = 0
  for (const tx of transactions) {
    if (!m.transaction(tx)) continue
    count++
    for (const e of tx.entries)
      if (shown.has(e.accountId) && m.entry(e)) total += e.amount
  }
  return { count, total }
}

/**
 * The query of the transactions behind a budget line's 活動 in a month
 * (`gx` on the budget page): a category with what is under it, a label,
 * or every category of a kind (the 支出 and 收入 headings).
 */
export function activityQuery(
  field: 'cat' | 'label' | 'kind',
  value: string,
  month: string,
): string {
  return `${queryWord(field, value)} date:${month}`
}

// ---------- completion

/** What the filter bar completes values from: the budget's own names. */
export interface QuerySources {
  /** The fields offered; every field when left out. */
  fields?: Array<Exclude<Field, 'text'>>
  /** Category paths, `飲食/外食`. */
  categories: Array<string>
  labels: Array<string>
  accounts: Array<string>
  payees: Array<string>
  /** The states `is:` offers; the transactions' when left out. */
  states?: Array<QueryState>
}

export interface Completion {
  /** The word put in place of the one at the caret. */
  word: string
  /** What the list shows. */
  label: string
  /** What it is (類別, 帳戶...), or what a field or date word means. */
  hint: string
  /** A field name: the value is typed next, so no space follows it. */
  field: boolean
}

/** Where a word of the text starts and ends, quotes included. */
function spans(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = []
  let start = -1
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') quoted = !quoted
    const space = !quoted && /\s/.test(ch)
    if (!space && start < 0) start = i
    if (space && start >= 0) {
      out.push({ start, end: i })
      start = -1
    }
  }
  if (start >= 0) out.push({ start, end: text.length })
  return out
}

const fieldHint: Record<Exclude<Field, 'text'>, string> = {
  cat: '類別（含子類別）',
  label: '標籤',
  kind: '支出或收入類別',
  acct: '帳戶',
  payee: '收付款對象',
  note: '備註',
  date: '日期',
  amt: '金額，例如 amt:>500',
  inv: '發票號碼，例如 inv:none',
  is: '狀態，例如 is:review（待確認）',
}

/** What `is:` says on a page with states of its own. */
function stateHint(states: Array<QueryState> | undefined): string {
  if (!states) return fieldHint.is
  const [st, hint] = states[0]
  return `狀態，例如 is:${st}（${hint.split('：')[0]}）`
}

/** The date words and periods offered after `date:`, today first. */
function dateWords(today: Date): Array<[word: string, hint: string]> {
  const y = today.getFullYear()
  const m = today.getMonth() + 1
  const last = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`
  return [
    ['thismonth', '本月'],
    ['lastmonth', '上個月'],
    ['thisyear', '今年'],
    ['lastyear', '去年'],
    ['last12months', '近 12 個月'],
    ['today', '今天'],
    ['yesterday', '昨天'],
    [`${y}-${pad(m)}`, '本月'],
    [last, '上個月'],
    [`${y}Q${Math.ceil(m / 3)}`, '這一季'],
    [`${y}`, '今年'],
    [`${last}..`, '上個月到現在'],
  ]
}

/** Names starting with `v` first, then those with it inside; case ignored. */
function ranked(names: Array<string>, v: string): Array<string> {
  const q = lower(v)
  const seen = new Set<string>()
  const starts: Array<string> = []
  const inside: Array<string> = []
  for (const n of names) {
    if (seen.has(n)) continue
    seen.add(n)
    const l = lower(n)
    if (l.startsWith(q)) starts.push(n)
    else if (l.includes(q)) inside.push(n)
  }
  return [...starts, ...inside]
}

/** At most this many completions are listed. */
const MAX_COMPLETIONS = 12

/**
 * The completions of the word at `caret` (ADR-194): field names while it
 * has no colon, with the budget's names it matches as `cat:…`, `payee:…`
 * and so on; after a field, its values. `from`/`to` is the word replaced,
 * a `-` or `not:` in front of it kept.
 */
export function queryCompletions(
  text: string,
  caret: number,
  sources: QuerySources,
  today: Date = new Date(),
): { from: number; to: number; options: Array<Completion> } {
  const span = spans(text).find((s) => s.start <= caret && caret <= s.end)
  const from = span?.start ?? caret
  const to = span?.end ?? caret
  let word = text.slice(from, to)
  let prefix = ''
  if (word.startsWith('not:')) prefix = 'not:'
  else if (word[0] === '-') prefix = '-'
  word = word.slice(prefix.length)
  const at = (options: Array<Completion>) => ({
    from: from + prefix.length,
    to,
    options: options.filter((o) => o.word !== word).slice(0, MAX_COMPLETIONS),
  })

  const valuesOf = (
    field: Exclude<Field, 'text'>,
    v: string,
  ): Array<Completion> => {
    const of = (names: Array<string>, hint: string) =>
      ranked(names, v).map((n) => ({
        word: queryWord(field, n),
        label: queryWord(field, n),
        hint,
        field: false,
      }))
    switch (field) {
      case 'cat':
        // A parent before what is under it; otherwise in the tree's order.
        return of(
          sources.categories.toSorted(
            (a, b) => a.split('/').length - b.split('/').length,
          ),
          '類別',
        )
      case 'label':
        return of(sources.labels, '標籤')
      case 'acct':
        return of(sources.accounts, '帳戶')
      case 'payee':
        return of(sources.payees, '收付款對象')
      case 'kind':
        return [
          ['expense', '所有支出類別'],
          ['income', '所有收入類別'],
        ]
          .filter(([k]) => k.startsWith(lower(v)))
          .map(([k, hint]) => ({
            word: `kind:${k}`,
            label: `kind:${k}`,
            hint,
            field: false,
          }))
      case 'is':
        return (sources.states ?? TRANSACTION_STATES)
          .filter(([st]) => st.startsWith(lower(v)))
          .map(([st, hint]) => ({
            word: `is:${st}`,
            label: `is:${st}`,
            hint,
            field: false,
          }))
      case 'date':
        return dateWords(today)
          .filter(([d]) => d.startsWith(lower(v)))
          .map(([d, hint]) => ({
            word: `date:${d}`,
            label: `date:${d}`,
            hint,
            field: false,
          }))
      case 'inv':
        return [
          ['none', '沒有發票號碼'],
          ['any', '有發票號碼'],
        ]
          .filter(([k]) => k.startsWith(lower(v)))
          .map(([k, hint]) => ({
            word: `inv:${k}`,
            label: `inv:${k}`,
            hint,
            field: false,
          }))
      default:
        return []
    }
  }

  const m = /^([^:]+):(.*)$/.exec(word)
  const field = m ? fieldOf.get(m[1].toLowerCase()) : undefined
  if (m && field) return at(valuesOf(field, m[2].replaceAll('"', '')))

  // No field yet: the fields its start names, then the names it matches.
  const offered =
    sources.fields ??
    (Object.keys(FIELD_NAMES) as Array<Exclude<Field, 'text'>>)
  const fields = offered
    .filter((f) => word === '' || f.startsWith(lower(word)))
    .map((f) => ({
      word: `${f}:`,
      label: `${f}:`,
      hint: f === 'is' ? stateHint(sources.states) : fieldHint[f],
      field: true,
    }))
  const names =
    word === ''
      ? []
      : (['cat', 'payee', 'acct', 'label'] as const)
          .filter((f) => offered.includes(f))
          .flatMap((f) => valuesOf(f, word))
  return at([...fields, ...names])
}
