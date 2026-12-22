/**
 * Quick entry on the phone (ADR-156, ADR-180): one transaction typed amount
 * first on a number pad, its payee, category, account and date picked from
 * lists. Pure, over the register's own rules (`register.ts`): the entry
 * becomes a register row, checked and sent as the register checks and sends
 * one, so the phone never has a rule of its own. Tested with plain node
 * (`quick-entry.test.ts`).
 */
import { amountInputValue } from './money.ts'
import {
  adjustmentCategory,
  evalAmount,
  invoiceOf,
  lineCategoryMode,
  newRow,
  normalizeInvoice,
  rank,
  splittingProblem,
  toInput,
  validateRow,
} from './register.ts'
import type { SharedPart } from './quick-split.ts'
import type {
  AccountRef,
  CategoryRef,
  Context,
  Row,
  TransactionInput,
} from './register.ts'

/** Money going out of the account, or coming in. */
export type Direction = 'out' | 'in'

export interface QuickEntry {
  id: string
  direction: Direction
  /** What the number pad has typed: digits, `.`, and `+ - * /`. */
  amount: string
  payee: string
  /** The other account of a transfer, picked instead of a payee. */
  transferTo: string | null
  categoryId: string | null
  accountId: string | null
  /** ISO date, yyyy-mm-dd. */
  date: string
  /** 備註; for a shared expense its 說明. */
  note: string
  /** 和朋友分: a shared expense with a friend or a group (`quick-split.ts`). */
  shared?: SharedPart | null
  /** The e-invoice's number as typed (ADR-209); absent in older drafts. */
  invoice?: string
}

export function newEntry(
  id: string,
  date: string,
  accountId: string | null,
): QuickEntry {
  return {
    id,
    direction: 'out',
    amount: '',
    payee: '',
    transferTo: null,
    categoryId: null,
    accountId,
    date,
    note: '',
  }
}

/** Whether nothing has been put into the entry but its defaults. */
export function isBlankEntry(e: QuickEntry): boolean {
  return (
    e.amount === '' &&
    !e.payee.trim() &&
    !e.transferTo &&
    !e.categoryId &&
    !e.note.trim() &&
    !e.shared
  )
}

// ---------- the number pad

export type PadKey =
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '00'
  | '.'
  | '+'
  | '-'
  | '*'
  | '/'
  | 'back'
  | 'clear'

const OPERATORS = new Set(['+', '-', '*', '/'])

/** Digits a pad expression may hold, so it stays a safe number. */
const MAX_LENGTH = 32

/** The number being typed at the end of the expression. */
function lastNumber(text: string): string {
  const m = /[\d.]*$/.exec(text)
  return m ? m[0] : ''
}

/**
 * The pad's text after a key: digits without leading zeros, at most the
 * currency's minor digits after `.`, one operator between numbers (a second
 * one replaces the first), `back` taking the last character off and
 * `clear` everything.
 */
export function pressPad(
  text: string,
  key: PadKey,
  minorUnits: number,
): string {
  if (key === 'clear') return ''
  if (key === 'back') return text.slice(0, -1)
  if (text.length >= MAX_LENGTH) return text
  const number = lastNumber(text)
  if (OPERATORS.has(key)) {
    if (text === '') return text
    const last = text.at(-1) ?? ''
    if (OPERATORS.has(last)) return text.slice(0, -1) + key
    // `12.` reads as 12.
    return (last === '.' ? text.slice(0, -1) : text) + key
  }
  if (key === '.') {
    if (minorUnits === 0 || number.includes('.')) return text
    return text + (number === '' ? '0.' : '.')
  }
  // Digits.
  const dot = number.indexOf('.')
  if (dot >= 0) {
    const room = minorUnits - (number.length - dot - 1)
    return room > 0 ? text + key.slice(0, room) : text
  }
  if (key === '00' && (number === '' || number === '0')) return text
  if (number === '0') return text.slice(0, -1) + key
  return text + key
}

/**
 * The amount the pad's text comes to, in minor units, an operator left at
 * the end read as not typed yet; null while it is empty or not a number.
 */
export function padValue(text: string, minorUnits: number): number | null {
  let t = text
  while (t && (OPERATORS.has(t.at(-1) ?? '') || t.endsWith('.')))
    t = t.slice(0, -1)
  if (t === '') return null
  return evalAmount(t, minorUnits)
}

/** Whether the text is a sum rather than one number. */
export function isExpression(text: string): boolean {
  return /\d[+\-*/]/.test(text)
}

/** The text as shown: `×` and `÷` for `*` and `/`, `−` for minus. */
export function showExpression(text: string): string {
  return text.replaceAll('*', '×').replaceAll('/', '÷').replaceAll('-', '−')
}

// ---------- choices

/**
 * The accounts an entry can be recorded in, in the budget's order: open
 * ones the user keeps by hand (friend, group and suspense accounts move
 * only through splitting, ADR-106, and come as `closed` in the refs).
 */
export function entryAccounts(ctx: Context): Array<AccountRef> {
  return [...ctx.accounts.values()].filter((a) => !a.closed)
}

/**
 * The account a new entry starts in: the one used last, while it can still
 * be used, else the first on-budget account, else the first.
 */
export function defaultAccount(
  ctx: Context,
  last: string | null,
): string | null {
  const usable = entryAccounts(ctx)
  if (last && usable.some((a) => a.id === last)) return last
  return (usable.find((a) => a.onBudget) ?? usable.at(0))?.id ?? null
}

/** Whether the entry asks for a category (ADR-023), as the register's cell does. */
export function needsCategory(e: QuickEntry, ctx: Context): boolean {
  return (
    e.accountId !== null &&
    lineCategoryMode(e.accountId, e.transferTo, ctx) === 'required'
  )
}

/** A category kept only where the entry still takes one. */
function keepCategory(e: QuickEntry, ctx: Context): QuickEntry {
  return e.accountId === null || needsCategory(e, ctx)
    ? e
    : { ...e, categoryId: null }
}

/**
 * Whether the entry may be a balance adjustment, by picking 餘額調整 as its
 * category (ADR-204): no transfer, on a budget account whose balance is kept
 * by hand (or none picked yet). The server works out the balance it keeps.
 */
export function canAdjust(e: QuickEntry, ctx: Context): boolean {
  if (e.transferTo) return false
  if (e.accountId === null) return true
  const account = ctx.accounts.get(e.accountId)
  return Boolean(account?.onBudget) && !account?.splitting
}

/**
 * Categories to pick from, best first: those matching the query; with no
 * query, the kind the direction usually takes (expense going out, income
 * coming in) before the other, each in the budget's order. With `entry`,
 * 餘額調整 comes last where the entry may be an adjustment (ADR-204).
 */
export function categoryChoices(
  ctx: Context,
  direction: Direction,
  query: string,
  entry: QuickEntry | null = null,
): Array<CategoryRef> {
  const usable = [...ctx.categories.values()].filter(
    (c) => !c.isSystem && !c.archived,
  )
  const adjustment =
    entry && canAdjust(entry, ctx) ? adjustmentCategory(ctx) : null
  const extra = adjustment ? [adjustment] : []
  if (query.trim()) return rank([...usable, ...extra], query, (c) => c.path)
  const first = direction === 'out' ? 'expense' : 'income'
  return [
    ...usable.filter((c) => c.kind === first),
    ...usable.filter((c) => c.kind !== first),
    ...extra,
  ]
}

export interface PayeeChoice {
  name: string
  lastCategoryId: string | null
  transactionCount: number
}

/**
 * Payees to pick from: those matching the query, or with none the most
 * used first. `fresh` is the typed name when no payee is called exactly
 * that, to add as a new one.
 */
export function payeeChoices(
  payees: Array<PayeeChoice>,
  query: string,
): { list: Array<PayeeChoice>; fresh: string | null } {
  const q = query.trim()
  if (!q) {
    return {
      list: payees.toSorted(
        (a, b) =>
          b.transactionCount - a.transactionCount ||
          a.name.localeCompare(b.name, 'zh-Hant'),
      ),
      fresh: null,
    }
  }
  return {
    list: rank(payees, q, (p) => p.name),
    fresh: payees.some((p) => p.name === q) ? null : q,
  }
}

/**
 * Pick a payee: the transfer goes, and a known payee fills in the category
 * it was last used with when none is picked yet, as the register's payee
 * cell does.
 */
export function choosePayee(
  e: QuickEntry,
  name: string,
  payees: Array<PayeeChoice>,
  ctx: Context,
): QuickEntry {
  const payee = name.trim()
  const known = payees.find((p) => p.name === payee)
  const next: QuickEntry = { ...e, payee, transferTo: null }
  if (known?.lastCategoryId && !e.categoryId) {
    const c = ctx.categories.get(known.lastCategoryId)
    if (c && !c.archived) next.categoryId = c.id
  }
  return keepCategory(next, ctx)
}

/** Pick another account to transfer to, instead of a payee. */
export function chooseTransfer(
  e: QuickEntry,
  accountId: string,
  ctx: Context,
): QuickEntry {
  return keepCategory({ ...e, payee: '', transferTo: accountId }, ctx)
}

/**
 * Pick the account the entry is recorded in; a transfer to that same
 * account is dropped.
 */
export function chooseAccount(
  e: QuickEntry,
  accountId: string,
  ctx: Context,
): QuickEntry {
  const transferTo = e.transferTo === accountId ? null : e.transferTo
  return keepCategory({ ...e, accountId, transferTo }, ctx)
}

/**
 * The payees offered above the pad, a tap each (ADR-234): those used most
 * whose last category is of the direction's kind, so one tap fills in the
 * payee and its category. None once a payee or a transfer is picked.
 */
export function payeeSuggestions(
  e: QuickEntry,
  payees: Array<PayeeChoice>,
  ctx: Context,
  count: number,
): Array<PayeeChoice> {
  if (e.payee.trim() || e.transferTo) return []
  const kind = e.direction === 'out' ? 'expense' : 'income'
  return payeeChoices(
    payees.filter((p) => {
      if (p.transactionCount === 0 || !p.lastCategoryId) return false
      const c = ctx.categories.get(p.lastCategoryId)
      return c !== undefined && !c.archived && !c.isSystem && c.kind === kind
    }),
    '',
  ).list.slice(0, count)
}

/**
 * The categories used most, best first: each as often as the payees last
 * recorded in it. None while too few are used for a shortcut to help.
 */
export function frequentCategories(
  payees: Array<PayeeChoice>,
  ctx: Context,
  direction: Direction,
  count: number,
): Array<string> {
  const kind = direction === 'out' ? 'expense' : 'income'
  const uses = new Map<string, number>()
  for (const p of payees) {
    const c = p.lastCategoryId ? ctx.categories.get(p.lastCategoryId) : null
    if (!c || c.archived || c.isSystem || c.kind !== kind) continue
    if (p.transactionCount > 0)
      uses.set(c.id, (uses.get(c.id) ?? 0) + p.transactionCount)
  }
  if (uses.size <= count) return []
  return [...uses]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(([id]) => id)
}

/**
 * Where a category is on the board it is picked from (ADR-234): under its
 * top-level parent by the rest of its path, one without subcategories under
 * its kind. The boards keep the order of `choices`, each group's together.
 */
export function categoryCells(
  choices: Array<CategoryRef>,
): Array<{ id: string; name: string; path: string; group: string }> {
  const top = (path: string) => path.split('/', 1)[0]
  const parents = new Set(
    choices.filter((c) => c.path.includes('/')).map((c) => top(c.path)),
  )
  const groups = new Map<string, Array<CategoryRef>>()
  for (const c of choices) {
    const group = c.isSystem
      ? '調整餘額'
      : parents.has(top(c.path))
        ? top(c.path)
        : c.kind === 'expense'
          ? '支出'
          : '收入'
    groups.set(group, [...(groups.get(group) ?? []), c])
  }
  return [...groups].flatMap(([group, list]) =>
    list.map((c) => ({
      id: c.id,
      name:
        parents.has(group) && c.path.includes('/')
          ? c.path.slice(c.path.indexOf('/') + 1)
          : c.name,
      path: c.path,
      group,
    })),
  )
}

/** A transfer's accounts as money moves, whichever of them the entry is in. */
export function transferSides(e: QuickEntry): {
  from: string | null
  to: string | null
} {
  return e.direction === 'out'
    ? { from: e.accountId, to: e.transferTo }
    : { from: e.transferTo, to: e.accountId }
}

/**
 * Pick one side of a transfer. The account already on the other side
 * changes places with it, so tapping them in any order works.
 */
export function chooseSide(
  e: QuickEntry,
  side: 'from' | 'to',
  accountId: string,
  ctx: Context,
): QuickEntry {
  const now = transferSides(e)
  const next = { ...now, [side]: accountId }
  if (next.from === next.to) {
    const other = side === 'from' ? 'to' : 'from'
    next[other] = now[side] === accountId ? null : now[side]
  }
  const [own, transferTo] =
    e.direction === 'out' ? [next.from, next.to] : [next.to, next.from]
  return keepCategory({ ...e, payee: '', accountId: own, transferTo }, ctx)
}

// ---------- saving

/**
 * The register row the entry stands for; null without an account or amount.
 * With `base`, the saved row it changes (ADR-180): the row keeps its id,
 * cleared state and the transaction it was, as an edit in the register does,
 * and another date puts it after that day's ordered ones (ADR-178).
 */
export function entryRow(
  e: QuickEntry,
  ctx: Context,
  base: Row | null = null,
): Row | null {
  const value = padValue(e.amount, ctx.minorUnits)
  if (e.accountId === null || value === null) return null
  const fields = {
    date: e.date,
    accountId: e.accountId,
    payee: e.payee.trim(),
    transferTo: e.transferTo,
    note: e.note.trim(),
    categoryId: needsCategory(e, ctx) ? e.categoryId : null,
    amount: e.direction === 'out' ? -value : value,
    // A number that does not read is entryProblem's to say.
    ...(e.invoice === undefined
      ? {}
      : { invoice: normalizeInvoice(e.invoice) ?? e.invoice.trim() }),
  }
  if (!base) return { ...newRow(e.id, e.date, e.accountId), ...fields }
  return {
    ...base,
    ...fields,
    dayOrder: e.date === base.date ? base.dayOrder : null,
  }
}

/** The entry a saved row is changed in on the phone. */
export function entryFromRow(row: Row, minorUnits: number): QuickEntry {
  return {
    id: row.id,
    direction: row.amount < 0 ? 'out' : 'in',
    amount:
      row.amount === 0
        ? ''
        : amountInputValue(Math.abs(row.amount), minorUnits),
    payee: row.payee,
    transferTo: row.transferTo,
    categoryId: row.categoryId,
    accountId: row.accountId,
    date: row.date,
    note: row.note,
    invoice: invoiceOf(row) ?? '',
  }
}

/**
 * Why a saved row cannot be changed in the phone's form, or null: splits,
 * opening balances and adjustments, a split written from another account,
 * instalment purchases (`withPlan`: ids of purchases with a plan, ADR-171)
 * and what splitting keeps are changed on a desktop or the splitting pages.
 * Swiping to clear or delete is checked again on its own.
 */
export function phoneLocked(
  row: Row,
  ctx: Context,
  withPlan: ReadonlySet<string>,
): string | null {
  if (row.planned) return '預定的交易請到排程頁修改'
  if (row.base?.sharedExpenseId) return '分帳產生的交易請到分帳頁修改'
  if (row.base?.entries.some((x) => ctx.accounts.get(x.accountId)?.splitting))
    return '朋友、群組和待確認付款帳戶只隨分帳變動，請到分帳頁修改'
  if (row.splits) return '拆分的交易請在電腦上修改'
  if (row.locked === 'opening')
    return isAnchorRow(row) && !row.base?.isOpening
      ? '餘額調整請在電腦上修改'
      : '期初餘額請在電腦上修改'
  if (row.locked === 'foreign') return '這筆交易從其他帳戶拆分，請在電腦上修改'
  if (withPlan.has(row.id)) return '分期的交易請在電腦上修改'
  return null
}

function isAnchorRow(row: Row): boolean {
  return Boolean(row.anchor)
}

/** A swipe's change of a row's cleared state; a string says why it cannot. */
export function toggleCleared(row: Row): Row | string {
  if (row.cleared === 'reconciled') return '已對帳的交易不能改核對狀態'
  return {
    ...row,
    cleared: row.cleared === 'cleared' ? 'uncleared' : 'cleared',
  }
}

/**
 * The cards of a register on the phone: one per transaction, newest first.
 * A register of several accounts has a transfer on both; its card is the
 * side money left, else the first.
 */
export function cardRows(rows: Array<Row>): Array<Row> {
  const byId = new Map<string, Row>()
  for (const r of rows) {
    const kept = byId.get(r.id)
    if (!kept || (kept.amount >= 0 && r.amount < 0)) byId.set(r.id, r)
  }
  const kept = new Set(byId.values())
  return rows.filter((r) => kept.has(r))
}

export interface CardDay {
  date: string
  rows: Array<Row>
  /** What the day's cards add up to. */
  total: number
}

/** Cards grouped by day, in the order given (newest first). */
export function cardDays(rows: Array<Row>): Array<CardDay> {
  const out: Array<CardDay> = []
  for (const r of rows) {
    const last = out.at(-1)
    if (last && last.date === r.date) {
      last.rows.push(r)
      last.total += r.amount
    } else out.push({ date: r.date, rows: [r], total: r.amount })
  }
  return out
}

export type EntryField =
  | 'amount'
  | 'payee'
  | 'category'
  | 'account'
  | 'date'
  | 'split'
  | 'invoice'

export interface EntryProblem {
  field: EntryField | null
  message: string
}

/** What keeps the entry from being saved, in the user's words; null when nothing. */
export function entryProblem(
  e: QuickEntry,
  ctx: Context,
  base: Row | null = null,
): EntryProblem | null {
  const value = padValue(e.amount, ctx.minorUnits)
  if (value === null) {
    return {
      field: 'amount',
      message: e.amount ? '看不懂這個金額' : '請輸入金額',
    }
  }
  if (value <= 0) return { field: 'amount', message: '金額要大於 0' }
  if (e.accountId === null) return { field: 'account', message: '請選帳戶' }
  if (e.invoice && normalizeInvoice(e.invoice) === null) {
    return {
      field: 'invoice',
      message:
        '發票號碼是兩個英文字母加八個數字，例如 XY12345678；幾張就用空白分開',
    }
  }
  const row = entryRow(e, ctx, base)
  if (!row) return { field: 'amount', message: '請輸入金額' }
  const problem = validateRow(row, ctx)
  if (problem) {
    const field: EntryField | null =
      problem.field === 'outflow' || problem.field === 'inflow'
        ? 'amount'
        : problem.field === 'note' || problem.field === 'cleared'
          ? null
          : problem.field
    // The row's words are the register's; the phone has no 帳戶 column.
    return {
      field,
      message:
        field === 'category' && !e.transferTo ? '請選類別' : problem.message,
    }
  }
  const kept = splittingProblem(row, ctx)
  return kept ? { field: null, message: kept } : null
}

/** What the batch endpoint is sent for the entry; null while it has a problem. */
export function entryInput(
  e: QuickEntry,
  ctx: Context,
  base: Row | null = null,
): TransactionInput | null {
  if (entryProblem(e, ctx, base)) return null
  const row = entryRow(e, ctx, base)
  return row ? toInput(row, ctx) : null
}

// ---------- the draft (ADR-043)

const DRAFT_VERSION = 1

/** A half-filled entry kept in localStorage, read back; null when not one. */
export function readEntryDraft(raw: string | null): QuickEntry | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as {
      version?: unknown
      entry?: Partial<Record<keyof QuickEntry, unknown>>
    }
    const e = parsed.entry
    if (
      parsed.version !== DRAFT_VERSION ||
      !e ||
      typeof e.id !== 'string' ||
      (e.direction !== 'out' && e.direction !== 'in') ||
      typeof e.amount !== 'string' ||
      typeof e.payee !== 'string' ||
      typeof e.note !== 'string' ||
      typeof e.date !== 'string'
    )
      return null
    return e as QuickEntry
  } catch {
    return null
  }
}

export function entryDraft(e: QuickEntry): string {
  return JSON.stringify({ version: DRAFT_VERSION, entry: e })
}
