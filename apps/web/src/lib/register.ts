/**
 * The account register's data model, without React: turning transactions
 * into editable rows for one account and back, parsing what is typed into
 * cells, validation, and running balances. Kept pure so it can be tested
 * with plain node (`register.test.ts`).
 */
import { amountInputValue, parseAmount } from './money.ts'
import type { Schemas } from './api'

export type Transaction = Schemas['Transaction']
export type TransactionInput = Schemas['TransactionInput']
export type EntryInput = Schemas['EntryInput']
export type ClearedState = Schemas['ClearedState']
export type Occurrence = Schemas['Occurrence']

/** A schedule's occurrence not yet posted, shown as a 預定 row (ADR-085). */
export interface Planned {
  scheduleId: string
  /** The date the rule gives; identifies the occurrence. */
  occurrence: string
  /** The amount is an estimate (shown with `~`). */
  estimate: boolean
}

/** A purchase split into instalments (ADR-171), as its schedule says. */
export interface Installment {
  /** The plan's schedule, changed from the purchase (ADR-173). */
  scheduleId: string
  /** The schedule's rule: `每月 15 日，共 11 次`. */
  rule: string
  /** The purchase, all periods (negative); null for schedules made before it was kept. */
  total: number | null
  count: number | null
  /** Each later period (negative). */
  each: number
  /** The plan's yearly rate, in percent; 0 or null without interest (ADR-172). */
  rate: number | null
  /** The periods its schedule posts, and the first of them (ADR-175). */
  left: number
  start: string
}

/**
 * Which period of its plan a row is (ADR-175): 1 for the purchase, else
 * that of the schedule's occurrence it was posted from (or is, 預定), the
 * plan's periods before its schedule counted; null when it is neither.
 */
export function installmentPeriod(
  row: Row,
  plans: Map<string, Installment>,
): { n: number; of: number | null } | null {
  const own = plans.get(row.id)
  if (own) return { n: 1, of: own.count }
  const scheduleId = row.planned?.scheduleId ?? row.base?.scheduleId
  const occurrence = row.planned?.occurrence ?? row.base?.occurrenceDate
  if (!scheduleId || !occurrence) return null
  const plan = [...plans.values()].find((p) => p.scheduleId === scheduleId)
  if (!plan) return null
  const [sy, sm] = plan.start.split('-').map(Number)
  const [oy, om] = occurrence.split('-').map(Number)
  const months = (oy - sy) * 12 + (om - sm)
  const before = plan.count === null ? 1 : plan.count - plan.left
  return { n: before + 1 + months, of: plan.count }
}

export interface AccountRef {
  id: string
  name: string
  onBudget: boolean
  closed: boolean
  /**
   * Kept by splitting, not by hand (ADR-106, ADR-038): a friend or group
   * account, or the suspense account of payments others recorded.
   */
  splitting?: 'friend' | 'suspense' | null
  /** A credit card (ADR-170): a transfer into it is a payment, 繳卡費. */
  creditCard?: boolean
  /** A card's autopay account, where `:pay` pays it from by default. */
  autopay?: string | null
}

export interface CategoryRef {
  id: string
  /** `飲食/外食` */
  path: string
  name: string
  kind: 'expense' | 'income'
  archived: boolean
  isSystem: boolean
  /** Which system category: 期初餘額 or 餘額調整 (ADR-200). */
  systemKey?: Schemas['Category']['systemKey']
}

export interface PayeeRef {
  name: string
  lastCategoryId: string | null
}

/**
 * One line of a split (ADR-068): part of the row's amount with its own
 * category and memo, or a transfer of that part to another account.
 */
export interface SplitLine {
  id: string
  transferTo: string | null
  categoryId: string | null
  memo: string
  /** Change in this account's balance, in minor units. */
  amount: number
  /** The other account's entry of a transfer line keeps its cleared state. */
  counterCleared: ClearedState
}

export type Column =
  | 'date'
  | 'account'
  | 'payee'
  | 'note'
  | 'category'
  | 'outflow'
  | 'inflow'
  | 'cleared'
  | 'invoice'

/** The editable columns of one account's register, left to right. */
export const columns: Array<Column> = [
  'date',
  'payee',
  'note',
  'category',
  'outflow',
  'inflow',
  'invoice',
  'cleared',
]

/** A register of several accounts also says whose each row is (ADR-071). */
export const multiColumns: Array<Column> = [
  'date',
  'account',
  'payee',
  'note',
  'category',
  'outflow',
  'inflow',
  'invoice',
  'cleared',
]

/**
 * One transaction as seen from one account: the editor's line. Typed values
 * only; text being typed lives in the cell editor until it is committed.
 */
export interface Row {
  /** Unique in the buffer: a transaction is on one row per account shown. */
  key: string
  /** The transaction's id. */
  id: string
  /** The account the row looks from. */
  accountId: string
  /** The saved transaction; null for a row that was never saved. */
  base: Transaction | null
  deleted: boolean
  /** ISO date, yyyy-mm-dd. */
  date: string
  payee: string
  /** The other account of a transfer (shown as `@name` in the payee cell). */
  transferTo: string | null
  note: string
  categoryId: string | null
  /** Change in this account's balance, in minor units; for a split, the sum of its lines. */
  amount: number
  cleared: ClearedState
  /** The lines of a split; null for a row with one category or transfer. */
  splits: Array<SplitLine> | null
  /**
   * `opening`: the account's opening balance; its category is fixed.
   * `foreign`: a split written from another account's side (ADR-068); only
   * date, payee, note and cleared are edited here.
   */
  locked: 'opening' | 'foreign' | null
  /**
   * An opening balance or a balance adjustment keeps the account's balance
   * (ADR-150): `balance` is what it keeps while the row's amount is
   * `amount`. The server derives the amount; a typed amount moves the
   * balance by the difference. Absent on rows from older drafts.
   */
  anchor?: { balance: number; amount: number } | null
  /**
   * A 預定 row: not saved yet; `base` is the transaction the occurrence
   * would post, so an untouched one is clean and an edited one posts with
   * the change on :w. Absent on rows from drafts older than schedules.
   */
  planned?: Planned | null
  /**
   * A purchase's instalment plan as changed here and not saved yet
   * (ADR-177): what :w makes of it, or takes back; absent when unchanged.
   * The row's amount is already the plan's first period.
   */
  plan?: PendingPlan
  /**
   * Where the transaction stands among those of its day (ADR-178), lower
   * earlier: set when rows are moved within their day (`moveInDay`); null
   * or absent keeps what the server has.
   */
  dayOrder?: number | null
  /**
   * The e-invoices it paid for (ADR-209, ADR-217), as `XY12345678`,
   * separated by spaces; '' for none. Absent on rows from older drafts,
   * which keep the saved ones.
   */
  invoice?: string
}

/** An instalment plan waiting for :w (ADR-177). */
export type PendingPlan =
  | { scheduleId: string; count: number; rate: number; total: number }
  | { scheduleId: string; remove: true; total: number }

export interface Context {
  accounts: Map<string, AccountRef>
  categories: Map<string, CategoryRef>
  minorUnits: number
}

/**
 * A transaction's entries as lines seen from one account: each entry on the
 * account is a line, and each entry on another account must pair with a line
 * of the opposite amount, which becomes a transfer line. Null when the
 * entries do not pair up (a split written from the other account's side).
 */
export function linesOf(
  tx: Transaction,
  accountId: string,
): Array<SplitLine> | null {
  const lines: Array<SplitLine> = tx.entries
    .filter((e) => e.accountId === accountId)
    .map((e) => ({
      id: e.id,
      transferTo: null,
      categoryId: e.categoryId,
      memo: e.memo,
      amount: e.amount,
      counterCleared: 'uncleared',
    }))
  for (const other of tx.entries.filter((e) => e.accountId !== accountId)) {
    const at = lines.findIndex(
      (l) =>
        l.transferTo === null &&
        l.amount === -other.amount &&
        (l.categoryId === null || other.categoryId === null),
    )
    if (at < 0) return null
    lines[at] = {
      ...lines[at],
      transferTo: other.accountId,
      categoryId: lines[at].categoryId ?? other.categoryId,
      counterCleared: other.cleared,
    }
  }
  return lines
}

/** The row an existing transaction is on this account. */
export function rowFromTransaction(tx: Transaction, accountId: string): Row {
  const mine = tx.entries.filter((e) => e.accountId === accountId)
  const row: Row = {
    key: rowKey(tx.id, accountId),
    id: tx.id,
    accountId,
    base: tx,
    deleted: false,
    date: tx.date,
    payee: tx.payeeName ?? '',
    transferTo: null,
    note: tx.note,
    categoryId: null,
    amount: mine.reduce((sum, e) => sum + e.amount, 0),
    cleared: mine[0]?.cleared ?? 'uncleared',
    splits: null,
    locked: null,
    dayOrder: tx.dayOrder ?? null,
    invoice: tx.invoiceNumbers.join(' '),
  }
  const lines = linesOf(tx, accountId)
  if (!lines) {
    row.locked = 'foreign'
  } else if (lines.length === 1) {
    // One category, or a transfer whose category (if any) is on whichever
    // side is on budget.
    row.transferTo = lines[0].transferTo
    row.categoryId = lines[0].categoryId
    if (tx.isOpening || tx.anchorBalance != null) row.locked = 'opening'
  } else {
    row.splits = lines
  }
  if (tx.anchorBalance != null) {
    row.anchor = { balance: tx.anchorBalance, amount: row.amount }
  }
  return row
}

/** The balance an opening balance or adjustment row keeps (ADR-150). */
export function anchorOf(row: Row): number | null {
  if (!row.anchor) return null
  return row.anchor.balance + (row.amount - row.anchor.amount)
}

/**
 * A balance adjustment (`:balance`, ADR-150): a row that makes the account's
 * balance `balance` at the end of `date`. Its amount is what the account's
 * rows up to then leave; the server works it out again when saved and keeps
 * it in step afterwards. On a budget account it goes to the pool, in the
 * 餘額調整 category (ADR-200).
 */
export function adjustmentRow(
  id: string,
  date: string,
  accountId: string,
  balance: number,
  rows: Array<Row>,
  ctx: Context,
): Row {
  const through = rows
    .filter(
      (r) =>
        r.accountId === accountId && !r.deleted && !r.planned && r.date <= date,
    )
    .reduce((sum, r) => sum + r.amount, 0)
  const amount = balance - through
  return {
    ...newRow(id, date, accountId),
    payee: '餘額調整',
    categoryId: ctx.accounts.get(accountId)?.onBudget
      ? (adjustmentCategory(ctx)?.id ?? null)
      : null,
    amount,
    cleared: 'cleared',
    locked: 'opening',
    anchor: { balance, amount },
  }
}

/** A balance adjustment (餘額調整): a kept balance that is not the opening. */
export function isAdjustment(row: Row): boolean {
  return Boolean(row.anchor) && !row.base?.isOpening
}

/** The system category balance adjustments are in (ADR-200). */
export function adjustmentCategory(ctx: Context): CategoryRef | null {
  return (
    [...ctx.categories.values()].find(
      (c) => c.systemKey === 'balance_adjustment',
    ) ?? null
  )
}

/**
 * Why picking 餘額調整 as a row's category cannot make it a balance
 * adjustment (ADR-200), or null when it can: one amount, no transfer or
 * split, on a budget account whose balance is kept by hand, and not a row
 * a schedule or a shared expense keeps.
 */
export function adjustmentBlocked(row: Row, ctx: Context): string | null {
  if (row.anchor) return row.base?.isOpening ? '期初餘額不能改成餘額調整' : null
  if (row.planned) return '預定的交易不能改成餘額調整'
  if (row.splits) return '拆分的交易不能改成餘額調整'
  if (row.transferTo) return '轉帳不能改成餘額調整'
  if (row.base?.sharedExpenseId)
    return '分帳產生的交易不能改成餘額調整，請到分帳頁面修改'
  if (row.base?.scheduleId || row.plan)
    return '排程或分期的交易不能改成餘額調整'
  const account = ctx.accounts.get(row.accountId)
  if (!account?.onBudget || account.splitting)
    return '只有預算內的現金、銀行和信用卡帳戶能調整餘額'
  return null
}

/**
 * The row made a balance adjustment by picking 餘額調整 as its category
 * (ADR-200): its amount is the adjustment, and from then on it keeps the
 * balance its account has at the end of its day with it (ADR-150), as a
 * `:balance` row does; or why it cannot be.
 */
export function asAdjustment(
  row: Row,
  rows: Array<Row>,
  ctx: Context,
): Row | string {
  const blocked = adjustmentBlocked(row, ctx)
  if (blocked) return blocked
  if (row.anchor) return row
  const category = adjustmentCategory(ctx)
  if (!category) return '這個帳本沒有「餘額調整」類別'
  const through = rows
    .filter(
      (r) =>
        r.key !== row.key &&
        r.accountId === row.accountId &&
        !r.deleted &&
        !r.planned &&
        r.date <= row.date,
    )
    .reduce((sum, r) => sum + r.amount, 0)
  return {
    ...row,
    payee: row.payee.trim() || '餘額調整',
    categoryId: category.id,
    cleared: 'cleared',
    locked: 'opening',
    anchor: { balance: through + row.amount, amount: row.amount },
  }
}

/**
 * Each account's opening day among the rows (ADR-199): the latest opening
 * balance that keeps a balance.
 */
export function openedOn(rows: Array<Row>): Map<string, string> {
  const out = new Map<string, string>()
  for (const r of rows) {
    if (!r.base?.isOpening || !r.anchor || r.deleted) continue
    const day = out.get(r.accountId)
    if (!day || r.date > day) out.set(r.accountId, r.date)
  }
  return out
}

/**
 * Whether a row is history (ADR-199): dated before its account's opening
 * balance, which already holds it, so its category is not spent from (it
 * counts as part of the opening).
 */
export function beforeOpening(row: Row, opened: Map<string, string>): boolean {
  const day = opened.get(row.accountId)
  return (
    day !== undefined &&
    row.date < day &&
    !row.base?.isOpening &&
    (row.categoryId !== null || Boolean(row.splits))
  )
}

export function rowKey(id: string, accountId: string): string {
  return `${id}:${accountId}`
}

/**
 * The rows of transactions for the accounts shown, newest first: one per
 * transaction and shown account it has entries on, in the accounts' order.
 */
export function rowsFromTransactions(
  transactions: Array<Transaction>,
  shown: Array<string>,
): Array<Row> {
  const rows: Array<Row> = []
  for (const tx of transactions) {
    const on = new Set(tx.entries.map((e) => e.accountId))
    for (const accountId of shown) {
      if (on.has(accountId)) rows.push(rowFromTransaction(tx, accountId))
    }
  }
  return rows.reverse()
}

/**
 * The id a 預定 row's transaction gets: the same for an occurrence every
 * time it is listed, so drafts of edited 預定 rows find their row again.
 * Shaped as a UUID (version 8, the custom one).
 */
export function plannedId(scheduleId: string, occurrence: string): string {
  const text = `${scheduleId}/${occurrence}`
  // Four 32-bit FNV-1a hashes, each seeded differently.
  const words = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b].map((seed) => {
    let h = seed >>> 0
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    return h.toString(16).padStart(8, '0')
  })
  const hex = words.join('')
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** The transaction an occurrence posts, as the server writes it (ADR-085). */
export function plannedTransaction(o: Occurrence): Transaction {
  const id = plannedId(o.scheduleId, o.occurrence)
  // An occurrence of several lines (a loan payment's principal and
  // interest, ADR-097) lists every entry it posts.
  const entries: Transaction['entries'] = o.entries?.map((e, i) => ({
    id: `${id}-${i}`,
    accountId: e.accountId,
    categoryId: e.categoryId,
    amount: e.amount,
    memo: e.memo,
    cleared: 'uncleared',
  })) ?? [
    {
      id: `${id}-0`,
      accountId: o.accountId,
      categoryId: o.categoryId,
      amount: o.amount,
      memo: '',
      cleared: 'uncleared',
    },
  ]
  if (!o.entries && o.transferAccountId) {
    entries.push({
      id: `${id}-1`,
      accountId: o.transferAccountId,
      categoryId: null,
      amount: -o.amount,
      memo: '',
      cleared: 'uncleared',
    })
  }
  return {
    id,
    date: o.date,
    payeeId: null,
    payeeName: o.payee || null,
    note: o.note,
    needsReview: false,
    isOpening: false,
    invoiceNumbers: [],
    entries,
  }
}

/**
 * The 預定 rows of the accounts shown, latest first, as transactions are:
 * an occurrence `upcoming` lists (earliest first) on each account it moves.
 */
export function plannedRows(
  upcoming: Array<Occurrence>,
  shown: Array<string>,
): Array<Row> {
  const byId = new Map(
    upcoming.map((o) => [plannedId(o.scheduleId, o.occurrence), o]),
  )
  return rowsFromTransactions(upcoming.map(plannedTransaction), shown).map(
    (row) => {
      const o = byId.get(row.id)
      return o
        ? {
            ...row,
            planned: {
              scheduleId: o.scheduleId,
              occurrence: o.occurrence,
              estimate: o.estimate,
            },
          }
        : row
    },
  )
}

/** The rows a register shows from the server: 預定 rows above saved ones. */
export function bufferRows(
  transactions: Array<Transaction>,
  upcoming: Array<Occurrence>,
  shown: Array<string>,
): Array<Row> {
  return [
    ...plannedRows(upcoming, shown),
    ...rowsFromTransactions(transactions, shown),
  ]
}

/**
 * Where a register opens: on the latest row that is not 預定, which are
 * above it and may fill the view (ADR-237); unsaved new rows come first.
 */
export function openingRow(rows: Array<Pick<Row, 'planned'>>): number {
  return Math.max(
    0,
    rows.findIndex((r) => !r.planned),
  )
}

/** What :w sends for a row: a 預定 row posts its occurrence. */
export function saveInput(row: Row, ctx: Context): TransactionInput {
  const input = toInput(row, ctx)
  if (!row.planned) return input
  return {
    ...input,
    occurrence: {
      scheduleId: row.planned.scheduleId,
      occurrence: row.planned.occurrence,
    },
  }
}

/** The transaction a row would save, as the register reads transactions. */
function asTransaction(row: Row, ctx: Context): Transaction {
  const input = toInput(row, ctx)
  return {
    id: row.id,
    date: input.date,
    payeeId: row.base?.payeeId ?? null,
    payeeName: input.payee || null,
    note: input.note,
    needsReview: row.base?.needsReview ?? false,
    isOpening: row.base?.isOpening ?? false,
    anchorBalance: input.anchorBalance ?? null,
    dayOrder: input.dayOrder ?? null,
    invoiceNumbers: input.invoiceNumbers ?? row.base?.invoiceNumbers ?? [],
    entries: input.entries.map((e, i) => ({ ...e, id: `${row.id}-${i}` })),
  }
}

/**
 * In a register of several accounts a transaction is on one row per account
 * shown (a transfer is on both of its accounts). After the row at `index`
 * changes, its transaction's other rows are rebuilt from it: rows of
 * accounts it left go, accounts it reached get a row under it, and deleting
 * one deletes them all.
 */
export function syncRows(
  rows: Array<Row>,
  index: number,
  ctx: Context,
  shown: Set<string>,
): Array<Row> {
  const row = rows[index]
  const others = rows.filter((r, i) => i !== index && r.id === row.id)
  let rebuilt: Array<Row>
  if (row.deleted) {
    rebuilt = others.map((r) => ({ ...r, deleted: true }))
  } else {
    const tx = asTransaction(row, ctx)
    const accounts = [...new Set(tx.entries.map((e) => e.accountId))].filter(
      (a) => a !== row.accountId && shown.has(a),
    )
    if (others.length === 0 && accounts.length === 0) return rows
    rebuilt = accounts.map((accountId) => {
      const before = others.find((r) => r.accountId === accountId)
      return {
        ...rowFromTransaction(tx, accountId),
        key: before?.key ?? rowKey(row.id, accountId),
        base: before?.base ?? row.base,
        planned: row.planned ?? null,
      }
    })
  }
  const rest = rows.filter((r, i) => i === index || r.id !== row.id)
  const at = rest.indexOf(row)
  return rest.toSpliced(at + 1, 0, ...rebuilt)
}

/**
 * The account whose register a foreign split is edited in: the one with the
 * most entries.
 */
export function foreignAccount(row: Row): string | null {
  const counts = new Map<string, number>()
  for (const e of row.base?.entries ?? []) {
    counts.set(e.accountId, (counts.get(e.accountId) ?? 0) + 1)
  }
  let best: string | null = null
  let most = 0
  for (const [id, n] of counts) {
    if (n > most) {
      best = id
      most = n
    }
  }
  return best
}

/** A split's lines, or the row's one category or transfer as a single line. */
export function splitLinesOf(row: Row, newId: () => string): Array<SplitLine> {
  if (row.splits) return row.splits
  return [
    {
      id: newId(),
      transferTo: row.transferTo,
      categoryId: row.categoryId,
      memo:
        row.base?.entries.find((e) => e.accountId === row.accountId)?.memo ??
        '',
      amount: row.amount,
      counterCleared: 'uncleared',
    },
  ]
}

export function isEmptyLine(line: SplitLine): boolean {
  return (
    line.amount === 0 &&
    !line.categoryId &&
    !line.transferTo &&
    !line.memo.trim()
  )
}

/**
 * The row with these split lines: empty lines are dropped, and one line left
 * makes it an ordinary row again.
 */
export function withSplits(row: Row, lines: Array<SplitLine>): Row {
  const kept = lines.filter((l) => !isEmptyLine(l))
  if (kept.length <= 1) {
    const line = kept.at(0)
    return {
      ...row,
      splits: null,
      transferTo: line?.transferTo ?? null,
      categoryId: line?.categoryId ?? null,
      amount: line?.amount ?? 0,
    }
  }
  return {
    ...row,
    splits: kept,
    transferTo: null,
    categoryId: null,
    amount: kept.reduce((sum, l) => sum + l.amount, 0),
  }
}

export function newRow(id: string, date: string, accountId: string): Row {
  return {
    key: rowKey(id, accountId),
    id,
    accountId,
    base: null,
    deleted: false,
    date,
    payee: '',
    transferTo: null,
    note: '',
    categoryId: null,
    amount: 0,
    cleared: 'uncleared',
    splits: null,
    locked: null,
    invoice: '',
  }
}

/**
 * A new row with nothing in it but its date and account (ADR-149): `:w`
 * leaves it out rather than saving an empty transaction.
 */
export function isBlankNew(row: Row): boolean {
  return (
    !row.base &&
    !row.payee.trim() &&
    !row.transferTo &&
    !row.note.trim() &&
    !row.categoryId &&
    row.amount === 0 &&
    !row.splits &&
    !row.invoice
  )
}

/**
 * What the category cell means for a row (ADR-023): a budget account needs a
 * category for money coming in or going out; a transfer needs one only when
 * it crosses between a budget and a tracking account; tracking accounts never
 * have one.
 */
export function categoryMode(
  row: Row,
  ctx: Context,
): 'required' | 'none' | 'locked' | 'split' {
  if (row.locked) return 'locked'
  if (row.splits) return 'split'
  return lineCategoryMode(row.accountId, row.transferTo, ctx)
}

/** The same rule for one line of a split, or a row's single category. */
export function lineCategoryMode(
  accountId: string,
  transferTo: string | null,
  ctx: Context,
): 'required' | 'none' {
  const me = ctx.accounts.get(accountId)
  if (!me) return 'none'
  if (transferTo) {
    const other = ctx.accounts.get(transferTo)
    return other && other.onBudget !== me.onBudget ? 'required' : 'none'
  }
  return me.onBudget ? 'required' : 'none'
}

/** The entries of one split line: this account's, and a transfer's other side. */
function lineEntries(
  line: SplitLine,
  accountId: string,
  ctx: Context,
  cleared: ClearedState,
): Array<EntryInput> {
  const me = ctx.accounts.get(accountId)
  if (!line.transferTo) {
    return [
      {
        accountId,
        categoryId: me?.onBudget ? line.categoryId : null,
        amount: line.amount,
        memo: line.memo.trim(),
        cleared,
      },
    ]
  }
  const other = ctx.accounts.get(line.transferTo)
  const crossing = Boolean(me && other && me.onBudget !== other.onBudget)
  return [
    {
      accountId,
      categoryId: crossing && me?.onBudget ? line.categoryId : null,
      amount: line.amount,
      memo: line.memo.trim(),
      cleared,
    },
    {
      accountId: line.transferTo,
      categoryId: crossing && other?.onBudget ? line.categoryId : null,
      amount: -line.amount,
      memo: line.memo.trim(),
      cleared: line.counterCleared,
    },
  ]
}

/** The entries a row stands for, as the batch endpoint takes them. */
export function toInput(row: Row, ctx: Context): TransactionInput {
  const me = ctx.accounts.get(row.accountId)
  const memoOf = (accountId: string) =>
    row.base?.entries.find((e) => e.accountId === accountId)?.memo ?? ''
  const clearedOf = (accountId: string) =>
    row.base?.entries.find((e) => e.accountId === accountId)?.cleared ??
    'uncleared'

  let entries: Array<EntryInput>
  if (row.splits) {
    entries = row.splits.flatMap((l) =>
      lineEntries(l, row.accountId, ctx, row.cleared),
    )
  } else if (row.locked === 'foreign' && row.base) {
    // On an account the transaction was not on: the one that paid what
    // waited for its account (`payFrom`, ADR-239).
    const named = !row.base.entries.some((e) => e.accountId === row.accountId)
    entries = row.base.entries.map((e) => {
      const paid =
        named &&
        e.categoryId === null &&
        ctx.accounts.get(e.accountId)?.splitting === 'suspense'
      return {
        accountId: paid ? row.accountId : e.accountId,
        categoryId: e.categoryId,
        amount: e.amount,
        memo: e.memo,
        cleared:
          paid || e.accountId === row.accountId ? row.cleared : e.cleared,
      }
    })
  } else if (row.transferTo) {
    const other = ctx.accounts.get(row.transferTo)
    const crossing = Boolean(me && other && me.onBudget !== other.onBudget)
    entries = [
      {
        accountId: row.accountId,
        categoryId: crossing && me?.onBudget ? row.categoryId : null,
        amount: row.amount,
        memo: memoOf(row.accountId),
        cleared: row.cleared,
      },
      {
        accountId: row.transferTo,
        categoryId: crossing && other?.onBudget ? row.categoryId : null,
        amount: -row.amount,
        memo: memoOf(row.transferTo),
        cleared: clearedOf(row.transferTo),
      },
    ]
  } else {
    entries = [
      {
        accountId: row.accountId,
        categoryId: me?.onBudget ? row.categoryId : null,
        amount: row.amount,
        memo: memoOf(row.accountId),
        cleared: row.cleared,
      },
    ]
  }
  const input: TransactionInput = {
    id: row.id,
    date: row.date,
    // A transfer keeps its payee too: splitting names who paid back (ADR-162).
    payee: row.payee.trim(),
    note: row.note.trim(),
    entries,
  }
  const anchor = anchorOf(row)
  if (anchor !== null) input.anchorBalance = anchor
  if (row.dayOrder != null) input.dayOrder = row.dayOrder
  // A new transaction sends numbers only when it has some.
  const invoice = invoiceOf(row)
  if (invoice !== null && (invoice !== '' || row.base))
    input.invoiceNumbers = invoiceNumbers(invoice)
  return input
}

/**
 * The invoice numbers a row saves (ADR-209, ADR-217), separated by spaces:
 * '' for none; null for a new row from an older draft, which sends none.
 */
export function invoiceOf(row: Row): string | null {
  if (row.invoice !== undefined) return row.invoice
  return row.base ? row.base.invoiceNumbers.join(' ') : null
}

/** A row's numbers as a list. */
export function invoiceNumbers(text: string): Array<string> {
  return text.split(' ').filter((n) => n !== '')
}

/**
 * Typed invoice numbers tidied as the server tidies them: spaces, hyphens
 * and commas go, letters become capitals, each number once, separated by a
 * space; '' for none, null when what is left is not numbers.
 */
export function normalizeInvoice(text: string): string | null {
  const tidy = text
    .replace(/[\s\-－‐—,，、;；/]+/g, '')
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0xfee0),
    )
    .toUpperCase()
  if (tidy === '') return ''
  if (!/^([A-Z]{2}[0-9]{8})+$/.test(tidy)) return null
  const numbers = tidy.match(/[A-Z]{2}[0-9]{8}/g) ?? []
  return [...new Set(numbers)].join(' ')
}

function canonical(input: TransactionInput): string {
  const entries = input.entries
    .map((e) => [e.accountId, e.categoryId ?? '', e.amount, e.memo, e.cleared])
    .sort((a, b) => String(a).localeCompare(String(b)))
  return JSON.stringify([
    input.date,
    input.payee,
    input.note,
    [...(input.invoiceNumbers ?? [])].sort().join(' '),
    entries,
  ])
}

function baseInput(tx: Transaction): TransactionInput {
  return {
    id: tx.id,
    date: tx.date,
    payee: tx.payeeName ?? '',
    note: tx.note,
    invoiceNumbers: tx.invoiceNumbers,
    entries: tx.entries.map((e) => ({
      accountId: e.accountId,
      categoryId: e.categoryId,
      amount: e.amount,
      memo: e.memo,
      cleared: e.cleared,
    })),
  }
}

export type RowStatus = 'clean' | 'new' | 'changed' | 'deleted'

/**
 * Statuses already worked out, per context and row. Rows are never changed
 * in place (an edit makes a new row), so an edit recomputes only the rows it
 * touched instead of comparing every row of the register again.
 */
const statusCache = new WeakMap<Context, WeakMap<Row, RowStatus>>()

export function rowStatus(row: Row, ctx: Context): RowStatus {
  if (!row.base) return 'new'
  if (row.deleted) return 'deleted'
  // A plan waiting for :w is a change, whatever the amount (ADR-177).
  if (row.plan) return 'changed'
  let known = statusCache.get(ctx)
  if (!known) {
    known = new WeakMap()
    statusCache.set(ctx, known)
  }
  let status = known.get(row)
  if (!status) {
    const saved = baseInput(row.base)
    status =
      canonical(toInput(row, ctx)) === canonical(saved) && !reordered(row)
        ? 'clean'
        : 'changed'
    known.set(row, status)
  }
  return status
}

/** Whether a row was given another place within its day (ADR-178). */
function reordered(row: Row): boolean {
  return row.dayOrder != null && row.dayOrder !== (row.base?.dayOrder ?? null)
}

/**
 * Whether a saved row's place within its day is all that changed
 * (ADR-178): :w sends it as an order, without writing it again.
 */
export function orderOnly(row: Row, ctx: Context): boolean {
  if (!row.base || row.deleted || row.plan || row.planned) return false
  if (!reordered(row)) return false
  const saved = baseInput(row.base)
  return canonical(toInput(row, ctx)) === canonical(saved)
}

/**
 * Whether a row can change places within its day: an opening balance
 * starts its day and an adjustment ends it (ADR-150), and a 預定 row is
 * not in the account yet.
 */
export function orderable(row: Row): boolean {
  return !row.planned && !row.anchor && !row.base?.isOpening
}

/**
 * Moves the rows `keys` `step` places among the rows of their day, as
 * editors move lines (rows are newest first, so a negative step is up, later
 * in the day; a block keeps together, a count moves further), then numbers
 * the transactions of that day from the bottom up (`dayOrder`, ADR-178) so
 * that saving keeps the order. Returns the rows, or why they cannot move.
 */
export function moveInDay(
  rows: Array<Row>,
  keys: ReadonlySet<string>,
  step: number,
): Array<Row> | string {
  const picked = rows.filter((r) => keys.has(r.key))
  if (picked.length === 0 || step === 0) return rows
  if (picked.some((r) => r.deleted)) return '標記刪除的交易不能調整順序'
  if (picked.some((r) => r.planned)) return '預定的交易還沒入帳，不能調整順序'
  if (picked.some((r) => !orderable(r)))
    return '期初餘額和餘額調整固定在當天的開頭和結尾，不能調整順序'
  const date = picked[0].date
  if (picked.some((r) => r.date !== date)) return '一次只能調整同一天的交易順序'
  const dir = step < 0 ? -1 : 1
  const next = [...rows]
  let moved = false
  for (let n = 0; n < Math.abs(step); n++) {
    let any = false
    // Up from the top, down from the bottom, so a block keeps together.
    const indices = [...next.keys()]
    for (const i of dir < 0 ? indices : indices.toReversed()) {
      const j = i + dir
      if (!keys.has(next[i].key) || j < 0 || j >= next.length) continue
      const there = next[j]
      if (keys.has(there.key) || there.date !== date || !orderable(there))
        continue
      next[j] = next[i]
      next[i] = there
      any = true
    }
    if (!any) break
    moved = true
  }
  if (!moved)
    return dir < 0
      ? '已經是這一天最上面（最晚）的一筆了；換到別天請改日期'
      : '已經是這一天最下面（最早）的一筆了；換到別天請改日期'
  return numberDay(next, date)
}

/**
 * The rows with the transactions of `date` numbered from the bottom of the
 * screen up (`dayOrder`, ADR-178), so that saving keeps the order shown. A
 * transaction on several rows (a transfer between accounts shown) stands
 * where its lowest row does.
 */
export function numberDay(rows: Array<Row>, date: string): Array<Row> {
  const order = new Map<string, number>()
  for (const r of rows.toReversed())
    if (r.date === date && orderable(r) && !r.deleted && !order.has(r.id))
      order.set(r.id, order.size + 1)
  return rows.map((r) => {
    const n = r.date === date ? order.get(r.id) : undefined
    return n === undefined || r.dayOrder === n ? r : { ...r, dayOrder: n }
  })
}

/**
 * p after dd (ADR-178): puts the transactions cut by dd back in at the
 * cursor, the same transactions rather than copies, as Vim puts a deleted
 * line: below the cursor's row (above when `after` is false), rows still
 * cut counting as gone, so `ddp` moves a transaction one row down and
 * `ddkP` one up. Their marks come off, every row of each goes with it
 * (`syncRows` rebuilds the others), and the days they land in are numbered
 * again. Returns the rows and where the first one put back is.
 */
export function putBack(
  rows: Array<Row>,
  back: Array<Row>,
  cursor: number,
  after: boolean,
  ctx: Context,
  shown: Set<string>,
): { rows: Array<Row>; at: number } {
  const ids = new Set(back.map((r) => r.id))
  const cut = (i: number) => ids.has(rows[i].id)
  // The row the cursor is on once the cut rows are gone: the next one
  // below, else the last one above, as after Vim's dd.
  let anchor = -1
  for (let i = cursor; i < rows.length; i++)
    if (!cut(i)) {
      anchor = i
      break
    }
  if (anchor < 0)
    for (let i = Math.min(cursor, rows.length - 1); i >= 0; i--)
      if (!cut(i)) {
        anchor = i
        break
      }
  const rest = rows.filter((r) => !ids.has(r.id))
  const j = anchor < 0 ? -1 : rest.indexOf(rows[anchor])
  const at = j < 0 ? 0 : j + (after ? 1 : 0)
  const placed = back.map((b) => ({
    ...(rows.find((r) => r.key === b.key) ?? b),
    deleted: false,
  }))
  let next = rest.toSpliced(at, 0, ...placed)
  for (const row of placed) {
    const i = next.findIndex((r) => r.key === row.key)
    next = syncRows(next, i, ctx, shown)
  }
  for (const date of new Set(placed.map((r) => r.date)))
    next = numberDay(next, date)
  return { rows: next, at }
}

export interface RowProblem {
  field: Column | null
  message: string
}

/** What is wrong with a row before it is sent, in the user's words. */
export function validateRow(row: Row, ctx: Context): RowProblem | null {
  if (row.deleted) return null
  if (!isIsoDate(row.date)) return { field: 'date', message: '日期不正確' }
  if (!ctx.accounts.has(row.accountId)) {
    return { field: 'account', message: '帳戶不存在' }
  }
  if (row.transferTo) {
    if (row.transferTo === row.accountId) {
      return { field: 'payee', message: '不能轉帳給同一個帳戶' }
    }
    if (!ctx.accounts.has(row.transferTo)) {
      return { field: 'payee', message: '轉帳的帳戶不存在' }
    }
  }
  if (row.splits) {
    for (const [i, line] of row.splits.entries()) {
      const at = `拆分第 ${i + 1} 行：`
      if (line.transferTo === row.accountId) {
        return { field: 'category', message: `${at}不能轉帳給同一個帳戶` }
      }
      if (line.transferTo && !ctx.accounts.has(line.transferTo)) {
        return { field: 'category', message: `${at}轉帳的帳戶不存在` }
      }
      if (
        lineCategoryMode(row.accountId, line.transferTo, ctx) === 'required' &&
        !line.categoryId &&
        line.amount !== 0
      ) {
        return {
          field: 'category',
          message: line.transferTo
            ? `${at}在預算內和預算外帳戶之間轉帳，需要選類別`
            : `${at}需要類別`,
        }
      }
    }
    return null
  }
  if (
    categoryMode(row, ctx) === 'required' &&
    !row.categoryId &&
    row.amount !== 0
  ) {
    return {
      field: 'category',
      message: row.transferTo
        ? '在預算內和預算外帳戶之間轉帳，需要選類別'
        : '預算內帳戶的交易需要類別',
    }
  }
  return null
}

/**
 * Why a row cannot be saved as it is because splitting keeps it, or null.
 * Friend, group and suspense accounts move only through shared expenses
 * (ADR-106): a transaction generated from one may only keep its date and
 * entries (account, whether categorized, amount), changing cleared states,
 * categories, memos, the note or the payee, and a payment from the suspense
 * account may name one of the budget's own on-budget accounts instead
 * (ADR-038); it is deleted with its expense. Any other transaction on those
 * accounts (what `syncOpenings` keeps in step) is not changed here at all.
 * The server's `sameShape` (transactions.go) is the same rule.
 */
export function splittingProblem(row: Row, ctx: Context): string | null {
  const base = row.base
  if (base?.sharedExpenseId) {
    if (row.deleted) return '分帳產生的交易要到分帳頁刪除'
    return keepsShape(toInput(row, ctx), base, ctx)
      ? null
      : '分帳產生的交易只能核對、換類別、改備註和收付款對象；日期、金額和帳戶請到分帳頁修改'
  }
  const touched = [
    ...(base?.entries ?? []),
    ...(row.deleted ? [] : toInput(row, ctx).entries),
  ]
  return touched.some((e) => ctx.accounts.get(e.accountId)?.splitting)
    ? '朋友、群組和待確認付款帳戶只隨分帳變動，請到分帳頁記'
    : null
}

/** Whether an edit of a shared expense's transaction keeps its shape. */
function keepsShape(
  input: TransactionInput,
  base: Transaction,
  ctx: Context,
): boolean {
  if (
    input.entries.length !== base.entries.length ||
    input.date !== base.date
  ) {
    return false
  }
  const shapeKey = (accountId: string, categorized: boolean, amount: number) =>
    `${accountId}|${categorized}|${amount}`
  const isSuspense = (id: string) =>
    ctx.accounts.get(id)?.splitting === 'suspense'
  const left = new Map<string, number>()
  // Uncategorized suspense entries, by amount.
  const suspense = new Map<number, number>()
  for (const e of base.entries) {
    if (isSuspense(e.accountId) && e.categoryId === null) {
      suspense.set(e.amount, (suspense.get(e.amount) ?? 0) + 1)
      continue
    }
    const k = shapeKey(e.accountId, e.categoryId !== null, e.amount)
    left.set(k, (left.get(k) ?? 0) + 1)
  }
  for (const e of input.entries) {
    const k = shapeKey(e.accountId, e.categoryId != null, e.amount)
    const n = left.get(k) ?? 0
    if (n > 0) {
      left.set(k, n - 1)
      continue
    }
    const paid = suspense.get(e.amount) ?? 0
    const account = ctx.accounts.get(e.accountId)
    if (
      e.categoryId == null &&
      paid > 0 &&
      account &&
      ((account.onBudget && !account.splitting) || isSuspense(e.accountId))
    ) {
      suspense.set(e.amount, paid - 1)
      continue
    }
    return false
  }
  return true
}

/** zh-TW messages for the batch endpoint's problem codes. */
export const problemMessages: Record<string, string> = {
  category_required: '預算內帳戶的交易需要類別',
  category_not_allowed: '預算外帳戶的交易不能有類別',
  unbalanced: '轉帳兩邊的金額不平',
  unknown_account: '帳戶不存在',
  unknown_category: '類別不存在',
  not_found: '找不到這筆交易，可能已在別處刪除',
  duplicate_id: '這筆交易重複出現',
  too_long: '內容太長',
  no_entries: '交易沒有內容',
  already_posted: '這一期已經入帳了，重新整理（:e!）看看',
  already_saved: '這一期已經入帳了，重新整理（:e!）看看',
  not_an_occurrence: '這個排程沒有這一期',
  occurrence_skipped: '這一期已經略過了',
  shared_transaction:
    '這筆是分帳產生的交易：只能核對、換類別、改備註和收付款對象，其他的請到分帳頁修改（:e! 還原）',
  anchor_shape: '期初餘額和餘額調整只能是一個帳戶的一筆，不能拆分或轉帳',
  anchor_account: '只有現金、銀行、信用卡和投資帳戶能設定餘額',
  invalid_invoice: '發票號碼是兩個英文字母加八個數字，例如 XY12345678',
  invoice_taken: '這張發票已經記在另一筆交易了',
}

export function problemColumn(field: string): Column | null {
  if (field === 'amount') return 'outflow'
  if (field === 'account') return 'payee'
  return (multiColumns as Array<string>).includes(field)
    ? (field as Column)
    : null
}

/**
 * Within a day: the opening balance, then saved rows, then unsaved ones,
 * then a balance adjustment, which keeps the balance at the day's end
 * (ADR-150).
 */
function sameDayRank(row: Row): number {
  if (row.base?.isOpening) return 0
  if (isAdjustment(row)) return 3
  // A new row moved within its day (ADR-178) stands where it was put.
  return row.base || row.dayOrder != null ? 1 : 2
}

/**
 * Balance after each row, for rows in display order (newest first). Rows
 * count by date; within a day the opening balance comes first, then saved
 * rows and rows moved within the day (ADR-178), then other unsaved ones,
 * each group bottom of the screen first, and a balance adjustment last.
 * Where `o` puts a row does not move it in time. Deleted and 預定 rows count
 * as 0.
 */
export function runningBalances(
  rows: Array<Row>,
  shown?: ReadonlySet<string>,
): Array<number> {
  const order = rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      if (a.row.date !== b.row.date) return a.row.date < b.row.date ? -1 : 1
      const kind = sameDayRank(a.row) - sameDayRank(b.row)
      return kind !== 0 ? kind : b.index - a.index
    })
  const out: Array<number> = Array.from({ length: rows.length }, () => 0)
  let balance = 0
  for (const { row, index } of order) {
    // 預定 rows are not in the account yet; a row moved to an account not
    // shown (ADR-167) has left it, though it stays on the page until :w.
    const moved = shown !== undefined && !shown.has(row.accountId)
    if (!row.deleted && !row.planned && !moved) balance += row.amount
    out[index] = balance
  }
  return out
}

// ---------- dates

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * The date of a line opened with `o` or `O` at `at`, from the cursor's
 * line `near` (the register and the 分帳 grid): the cursor's date, so the
 * entries of a day go in one after another; today when there is no line
 * yet or the line opens above the first (`O` there, newest first).
 */
export function openedDate(
  near: { date: string } | undefined,
  at: number,
  today: string,
): string {
  return at <= 0 || !near ? today : near.date
}

function isIsoDate(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && makeDate(s) !== null
}

function makeDate(s: string): Date | null {
  const [y, m, d] = s.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  return date.getFullYear() === y &&
    date.getMonth() === m - 1 &&
    date.getDate() === d
    ? date
    : null
}

function build(y: number, m: number, d: number): string | null {
  const iso = `${y}-${pad(m)}-${pad(d)}`
  return makeDate(iso) ? iso : null
}

/**
 * Reads a typed date, the one way every date in the app is typed (ADR-168):
 * `t` or `今天` (today), `y` or `昨天`, `-1`/`+2` (days from today), `5`
 * (the 5th of this month), `11/5` (in the year of `base`, the date the cell
 * had, else this year), `2027/11/05` or `2027-11-05` (another year: the
 * year typed in full). Returns an ISO date or null.
 */
export function parseDate(
  text: string,
  today: Date,
  base?: string | null,
): string | null {
  const s = text.trim().toLowerCase()
  if (s === 't' || s === 'today' || s === '今天' || s === '.') {
    return isoDate(today)
  }
  if (s === 'y' || s === '昨天') {
    return isoDate(
      new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1),
    )
  }
  let m = /^([+-])(\d{1,3})$/.exec(s)
  if (m) {
    const n = Number(m[2]) * (m[1] === '-' ? -1 : 1)
    return isoDate(
      new Date(today.getFullYear(), today.getMonth(), today.getDate() + n),
    )
  }
  if (/^\d{1,2}$/.test(s)) {
    return build(today.getFullYear(), today.getMonth() + 1, Number(s))
  }
  m = /^(\d{1,2})[/.-](\d{1,2})$/.exec(s)
  if (m) {
    const year = base ? Number(base.slice(0, 4)) : today.getFullYear()
    return build(year, Number(m[1]), Number(m[2]))
  }
  m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(s)
  if (m) return build(Number(m[1]), Number(m[2]), Number(m[3]))
  return null
}

/**
 * How every date reads, shown or edited (ADR-168): `11/05` whatever the
 * year. Typing it back keeps the year the cell had (`parseDate`'s `base`);
 * another year is typed in full. The full date goes in tooltips
 * (`fullDate`).
 */
export function formatDate(iso: string): string {
  const [, m, d] = iso.split('-')
  return `${m}/${d}`
}

/** `2025/11/05`, for a tooltip. */
export function fullDate(iso: string): string {
  return iso.replaceAll('-', '/')
}

// ---------- amounts

/**
 * Reads a typed amount into minor units: a plain number (`1,280`) or simple
 * arithmetic (`120*3`, `(450+30)/2`). Results are rounded to the currency's
 * minor unit; null when it is not a valid amount.
 */
export function evalAmount(text: string, minorUnits: number): number | null {
  const plain = parseAmount(text, minorUnits)
  if (plain !== null) return plain
  const tokens = text.replaceAll(/[\s,]/g, '').match(/\d*\.?\d+|[-+*/()]/g)
  if (!tokens || tokens.join('') !== text.replaceAll(/[\s,]/g, '')) return null
  let i = 0
  const peek = (): string | undefined => tokens.at(i)
  const next = (): string | undefined => tokens.at(i++)
  // expr := term (('+'|'-') term)* ; term := factor (('*'|'/') factor)*
  // factor := ('-'|'+') factor | number | '(' expr ')'
  const expr = (): number => {
    let v = term()
    while (peek() === '+' || peek() === '-') {
      v = next() === '+' ? v + term() : v - term()
    }
    return v
  }
  const term = (): number => {
    let v = factor()
    while (peek() === '*' || peek() === '/') {
      v = next() === '*' ? v * factor() : v / factor()
    }
    return v
  }
  const factor = (): number => {
    const t = next()
    if (t === '-') return -factor()
    if (t === '+') return factor()
    if (t === '(') {
      const v = expr()
      if (next() !== ')') return Number.NaN
      return v
    }
    return t !== undefined && /^\d*\.?\d+$/.test(t) ? Number(t) : Number.NaN
  }
  const value = expr()
  if (i !== tokens.length || !Number.isFinite(value)) return null
  const minor = Math.round(value * 10 ** minorUnits)
  return Number.isSafeInteger(minor) ? minor : null
}

/** The text a money cell starts editing from. */
export function amountCellText(
  amount: number,
  column: 'outflow' | 'inflow',
  minorUnits: number,
): string {
  if (column === 'outflow' && amount < 0) {
    return amountInputValue(-amount, minorUnits)
  }
  if (column === 'inflow' && amount > 0) {
    return amountInputValue(amount, minorUnits)
  }
  return ''
}

/**
 * A category path that fits where `fits` says, cut from the front a
 * segment at a time so that its last parts, which tell it apart, stay:
 * `Daily/Transportation/Parking` becomes `…/Transportation/Parking`, then
 * `…/Parking`. A last part too long by itself is left for the cell to cut.
 */
export function fitPath(path: string, fits: (text: string) => boolean): string {
  if (fits(path)) return path
  const parts = path.split('/')
  for (let i = 1; i < parts.length; i++) {
    const cut = `…/${parts.slice(i).join('/')}`
    if (fits(cut) || i === parts.length - 1) return cut
  }
  return path
}

// ---------- completion

/**
 * How well `query` matches `text`: higher is better, -1 is no match. A
 * substring beats a scattered subsequence; earlier beats later.
 */
export function matchScore(query: string, text: string): number {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const t = text.toLowerCase()
  const at = t.indexOf(q)
  if (at >= 0) return 1000 - at * 10 - (t.length - q.length)
  let pos = 0
  let gaps = 0
  for (const ch of q) {
    const found = t.indexOf(ch, pos)
    if (found < 0) return -1
    gaps += found - pos
    pos = found + 1
  }
  return 500 - gaps * 5 - t.length
}

/**
 * The items matching `query`, best first. Every match is offered by default:
 * the completion list scrolls, and an option past the first few must still
 * be reachable (`limit` only for callers that want a few).
 */
export function rank<T>(
  items: Array<T>,
  query: string,
  text: (item: T) => string,
  limit = Infinity,
): Array<T> {
  return items
    .map((item) => ({ item, score: matchScore(query, text(item)) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item)
}

/**
 * `rank` for a cell editor. While the text is still the cell's own value
 * (`own`: insert entered with i on a filled cell, nothing typed yet), every
 * option is offered with that value first, so another one can be picked
 * without erasing it; once something is typed, only what matches it.
 */
export function rankCell<T>(
  items: Array<T>,
  edit: string,
  own: string | null,
  text: (item: T) => string,
  limit = Infinity,
): Array<T> {
  if (own === null || edit === '' || edit !== own) {
    return rank(items, edit, text, limit)
  }
  const current = items.find((item) => text(item) === edit)
  const rest = rank(
    items.filter((item) => item !== current),
    '',
    text,
    current ? limit - 1 : limit,
  )
  return current ? [current, ...rest] : rest
}

/** Categories with their full paths, from the API's flat list. */
export function categoryRefs(
  list: Array<Schemas['Category']>,
): Map<string, CategoryRef> {
  const byId = new Map(list.map((c) => [c.id, c]))
  const pathOf = (c: Schemas['Category']): string => {
    const parent = c.parentId ? byId.get(c.parentId) : undefined
    return parent ? `${pathOf(parent)}/${c.name}` : c.name
  }
  const archivedOf = (c: Schemas['Category']): boolean => {
    const parent = c.parentId ? byId.get(c.parentId) : undefined
    return c.archived || (parent ? archivedOf(parent) : false)
  }
  return new Map(
    list.map((c) => [
      c.id,
      {
        id: c.id,
        path: pathOf(c),
        name: c.name,
        kind: c.kind,
        archived: archivedOf(c),
        isSystem: c.isSystem,
        systemKey: c.systemKey,
      },
    ]),
  )
}

/**
 * The category a typed text names: an exact path, else a category whose own
 * name matches and is the only one with that name.
 */
export function findCategory(
  text: string,
  categories: Iterable<CategoryRef>,
): CategoryRef | null {
  const s = text.trim()
  const usable = [...categories].filter((c) => !c.isSystem)
  const exact = usable.find((c) => c.path === s)
  if (exact) return exact
  const byName = usable.filter((c) => c.name === s)
  return byName.length === 1 ? byName[0] : null
}

/**
 * An undo step (a snapshot of the buffer) laid over the buffer as it is
 * saved now, for standard mode, which saves as it goes (ADR-155): each row
 * keeps the snapshot's content and takes what is saved now as its base, so
 * saving the result makes the saved state the snapshot's. A transaction
 * saved since the snapshot is marked deleted again; one deleted and saved
 * since comes back as new (with its id, which the batch inserts again);
 * a row the snapshot had marked deleted and that is gone now stays gone.
 */
export function rebase(target: Array<Row>, now: Array<Row>): Array<Row> {
  const nowByKey = new Map(now.map((r) => [r.key, r]))
  const kept = new Set(target.map((r) => r.key))
  const out: Array<Row> = []
  for (const r of target) {
    const n = nowByKey.get(r.key)
    if (n) out.push({ ...r, base: n.base, anchor: n.anchor ?? r.anchor })
    else if (r.planned) out.push(r)
    else if (!r.deleted) out.push({ ...r, base: null })
  }
  for (const n of now) {
    if (!kept.has(n.key) && n.base && !n.planned) {
      out.push({ ...n, deleted: true })
    }
  }
  return out
}

/**
 * Lines as tab-separated text, as spreadsheets copy and paste them; tabs
 * and line breaks inside a value become spaces.
 */
export function toTsv(lines: Array<Array<string>>): string {
  return lines
    .map((cells) => cells.map((c) => c.replace(/[\t\r\n]+/g, ' ')).join('\t'))
    .join('\n')
}

/**
 * Tab-separated text as lines of cells, as Excel and Google Sheets copy
 * them: a value with a tab, a line break or a quote is quoted, its quotes
 * doubled. Empty lines are dropped.
 */
export function parseTsv(text: string): Array<Array<string>> {
  const lines: Array<Array<string>> = []
  let cells: Array<string> = []
  let cell = ''
  let quoted = false
  let i = 0
  const endLine = () => {
    cells.push(cell)
    if (cells.some((c) => c.trim() !== '')) lines.push(cells)
    cells = []
    cell = ''
  }
  while (i < text.length) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i += 2
        continue
      }
      if (ch === '"') quoted = false
      else cell += ch
      i++
      continue
    }
    if (ch === '"' && cell === '') quoted = true
    else if (ch === '\t') {
      cells.push(cell)
      cell = ''
    } else if (ch === '\r') {
      // \r\n ends a line once.
    } else if (ch === '\n') endLine()
    else cell += ch
    i++
  }
  endLine()
  return lines
}
