/**
 * The schedules page's data model (ADR-084..086), without React: a schedule
 * as an editable line and back, what typing into each cell changes, and
 * validation. Pure, tested with plain node (`schedules.test.ts`).
 */
import { amountInputValue, formatAmount } from './money.ts'
import {
  evalAmount,
  findCategory,
  formatDate,
  lineCategoryMode,
  parseDate,
} from './register.ts'
import {
  addDays,
  describeRRule,
  nextOccurrences,
  parseRule,
} from './schedule-rule.ts'
import type { Schemas } from './api'
import type { Context, Row } from './register.ts'
import type { HolidayShift, Occurrence } from './schedule-rule.ts'

export type Schedule = Schemas['Schedule']
export type ScheduleInput = Schemas['ScheduleInput']
export type BudgetMode = Schemas['BudgetMode']

export type ScheduleColumn =
  | 'rule'
  | 'next'
  | 'payee'
  | 'note'
  | 'category'
  | 'account'
  | 'outflow'
  | 'inflow'
  | 'estimate'
  | 'mode'

export const scheduleColumns: Array<ScheduleColumn> = [
  'rule',
  'next',
  'payee',
  'note',
  'category',
  'account',
  'outflow',
  'inflow',
  'estimate',
  'mode',
]

export const scheduleLabels: Record<ScheduleColumn, string> = {
  rule: '週期',
  next: '下次',
  payee: '收付款對象',
  note: '備註',
  category: '類別',
  account: '帳戶',
  outflow: '支出',
  inflow: '收入',
  estimate: '預估',
  mode: '預算方式',
}

export const modeLabels: Record<BudgetMode, string> = {
  notBudgeted: '不納入',
  full: '到期月全額',
  spread: '平均攤提',
}

/** One schedule as the page edits it. */
export interface ScheduleRow {
  id: string
  /** The saved schedule; null for a line never saved. */
  base: Schedule | null
  deleted: boolean
  /**
   * The rule as text. Typed rules are kept as `describeRule` shows them;
   * the cell always shows that (`ruleText`), whatever an older save kept.
   */
  source: string
  /** The RRULE; empty until a rule is typed. */
  rule: string
  shift: HolidayShift
  /** DTSTART, ISO; empty until a rule is typed. */
  start: string
  payee: string
  transferTo: string | null
  note: string
  categoryId: string | null
  accountId: string
  /** Change in the account's balance per occurrence, in minor units. */
  amount: number
  estimate: boolean
  budgetMode: BudgetMode
  paused: boolean
}

export type ScheduleStatus = 'clean' | 'new' | 'changed' | 'deleted'

export interface ScheduleProblem {
  field: ScheduleColumn | null
  message: string
}

export type ScheduleManaged = Schemas['ScheduleManaged']

/**
 * The account settings keeping a line, for a card's autopay or a loan's
 * payments (ADR-152): such a line is read-only, its amount computed when it
 * posts.
 */
export function managedOf(row: ScheduleRow): ScheduleManaged | null {
  return row.base?.managed ?? null
}

export const managedLabels: Record<ScheduleManaged['kind'], string> = {
  autopay: '信用卡自動扣款',
  loan: '貸款還款',
  installment: '分期',
}

/** What a read-only line shows for its amount. */
export const managedAmountText: Record<ScheduleManaged['kind'], string> = {
  autopay: '依帳單',
  loan: '依還款表',
  installment: '',
}

/** Why a read-only line cannot be changed here, and where it is. */
export function managedReason(m: ScheduleManaged): string {
  if (m.kind === 'installment')
    return '分期在那筆刷卡交易的「分期」欄改：gx 打開它的帳戶，za 展開那筆'
  return m.kind === 'autopay'
    ? '信用卡自動扣款在卡片的設定裡改：gx 打開那張卡'
    : '貸款還款在貸款設定裡改：gx 打開那筆貸款'
}

/** The account `gx` opens: the card or loan of a read-only line, else the line's account. */
export function lineAccount(row: ScheduleRow): string {
  return managedOf(row)?.accountId ?? row.accountId
}

export function rowFromSchedule(s: Schedule): ScheduleRow {
  return {
    id: s.id,
    base: s,
    deleted: false,
    source: s.source,
    rule: s.rule,
    shift: s.holidayShift,
    start: s.start,
    payee: s.payee,
    transferTo: s.transferAccountId,
    note: s.note,
    categoryId: s.categoryId,
    accountId: s.accountId,
    amount: s.amount,
    estimate: s.estimate,
    budgetMode: s.budgetMode,
    paused: s.paused,
  }
}

/** A blank line on an account; spending is budgeted in full by default (ADR-086). */
export function newScheduleRow(id: string, accountId: string): ScheduleRow {
  return {
    id,
    base: null,
    deleted: false,
    source: '',
    rule: '',
    shift: 'noShift',
    start: '',
    payee: '',
    transferTo: null,
    note: '',
    categoryId: null,
    accountId,
    amount: 0,
    estimate: false,
    budgetMode: 'full',
    paused: false,
  }
}

export function toScheduleInput(row: ScheduleRow): ScheduleInput {
  return {
    id: row.id,
    source: row.source,
    rule: row.rule,
    start: row.start,
    holidayShift: row.shift,
    payee: row.transferTo ? '' : row.payee,
    note: row.note,
    accountId: row.accountId,
    transferAccountId: row.transferTo,
    categoryId: row.categoryId,
    amount: row.amount,
    estimate: row.estimate,
    budgetMode: row.budgetMode,
    paused: row.paused,
  }
}

function inputOf(s: Schedule): ScheduleInput {
  return toScheduleInput(rowFromSchedule(s))
}

export function scheduleStatus(row: ScheduleRow): ScheduleStatus {
  if (row.deleted) return 'deleted'
  if (!row.base) return 'new'
  return JSON.stringify(toScheduleInput(row)) ===
    JSON.stringify(inputOf(row.base))
    ? 'clean'
    : 'changed'
}

/** What has to be right before :w, the first problem only. */
export function validateSchedule(
  row: ScheduleRow,
  ctx: Context,
): ScheduleProblem | null {
  if (row.deleted) return null
  if (!row.rule)
    return { field: 'rule', message: '請輸入週期，例如：每月 5 日' }
  if (!row.start) return { field: 'next', message: '請輸入下次的日期' }
  if (!ctx.accounts.has(row.accountId)) {
    return { field: 'account', message: '請選擇帳戶' }
  }
  if (row.amount === 0) return { field: 'outflow', message: '請輸入金額' }
  if (
    lineCategoryMode(row.accountId, row.transferTo, ctx) === 'required' &&
    !row.categoryId
  ) {
    return { field: 'category', message: '預算內帳戶的排程需要類別' }
  }
  return null
}

/**
 * The next occurrence the line shows: the server's for a saved schedule
 * whose rule and start are untouched (it knows what was posted), else the
 * first one from its start, or from today when that is later. Null when the
 * rule has ended or there is no rule yet.
 */
export function nextOf(
  row: ScheduleRow,
  today: string,
  off?: (iso: string) => boolean,
): Occurrence | null {
  const b = row.base
  if (
    b &&
    b.rule === row.rule &&
    b.start === row.start &&
    b.holidayShift === row.shift
  ) {
    return b.nextOccurrence && b.nextDate
      ? { nominal: b.nextOccurrence, date: b.nextDate }
      : null
  }
  if (!row.rule || !row.start) return null
  const from = row.base && row.start < today ? today : row.start
  return (
    nextOccurrences(row.rule, row.start, row.shift, from, 1, off).at(0) ?? null
  )
}

/** Amount cell text (whether it is an estimate is its own column, ADR-107). */
export function scheduleAmountText(
  row: ScheduleRow,
  column: 'outflow' | 'inflow',
  minorUnits: number,
  forInput = false,
): string {
  const show = column === 'outflow' ? row.amount < 0 : row.amount > 0
  if (!show) return ''
  const abs = Math.abs(row.amount)
  const text = forInput
    ? amountInputValue(abs, minorUnits)
    : formatAmount(abs, minorUnits)
  return text
}

/** A typed budget mode: its label, the first character of it, or its code. */
export function parseMode(text: string): BudgetMode | null {
  const s = text.trim()
  if (!s) return null
  for (const [mode, label] of Object.entries(modeLabels)) {
    if (label.startsWith(s) || mode === s) return mode as BudgetMode
  }
  if ('全額'.startsWith(s)) return 'full'
  if ('攤提'.startsWith(s)) return 'spread'
  return null
}

/**
 * What typing `text` into a cell changes, or why it cannot (a message).
 * `today` is ISO; a rule typed on a line starts it at its first occurrence
 * from today, which is what 下次 shows (and can be typed over).
 */
export function schedulePatch(
  row: ScheduleRow,
  column: ScheduleColumn,
  text: string,
  ctx: Context,
  today: string,
  /** The 下一期 the cell showed, whose year `12/05` keeps. */
  shown?: string | null,
): Partial<ScheduleRow> | string {
  const managed = managedOf(row)
  if (managed) return managedReason(managed)
  const value = text.trim()
  switch (column) {
    case 'rule': {
      const parsed = parseRule(value)
      if ('error' in parsed) return parsed.error
      if (parsed.rule === row.rule && parsed.shift === row.shift) return {}
      const source = describeRRule(parsed.rule, parsed.shift) ?? value
      const first = nextOccurrences(
        parsed.rule,
        today,
        parsed.shift,
        today,
        1,
      ).at(0)
      if (!first) return '這個週期在今天之後沒有任何一期'
      return {
        source,
        rule: parsed.rule,
        shift: parsed.shift,
        start: first.nominal,
      }
    }
    case 'next': {
      const [y, m, d] = today.split('-').map(Number)
      const date = parseDate(value, new Date(y, m - 1, d), shown ?? row.start)
      if (!date) return '看不懂這個日期：可以輸入 t、+3、5、12/5 或 2026-12-05'
      if (!row.rule) return '先輸入週期'
      if (nextOccurrences(row.rule, date, row.shift, date, 1).length === 0) {
        return '從這一天起，這個週期沒有任何一期'
      }
      return { start: date }
    }
    case 'payee': {
      if (value.startsWith('@')) {
        const name = value.slice(1).trim()
        const account = [...ctx.accounts.values()].find((a) => a.name === name)
        if (!account) return `找不到帳戶「${name}」`
        if (account.id === row.accountId) return '不能轉帳給同一個帳戶'
        const next = { ...row, transferTo: account.id, payee: '' }
        return {
          transferTo: account.id,
          payee: '',
          categoryId:
            lineCategoryMode(next.accountId, next.transferTo, ctx) === 'none'
              ? null
              : row.categoryId,
        }
      }
      const next = { ...row, transferTo: null }
      return {
        transferTo: null,
        payee: value,
        categoryId:
          lineCategoryMode(next.accountId, null, ctx) === 'none'
            ? null
            : row.categoryId,
      }
    }
    case 'note':
      return { note: value }
    case 'category': {
      if (!value) return { categoryId: null }
      if (lineCategoryMode(row.accountId, row.transferTo, ctx) === 'none') {
        return '這個排程不需要類別'
      }
      const found = findCategory(value, ctx.categories.values())
      if (!found) return `找不到類別「${value}」：請從清單選，或輸入完整路徑`
      return { categoryId: found.id }
    }
    case 'account': {
      const account = [...ctx.accounts.values()].find(
        (a) => a.name === value && !a.closed,
      )
      if (!account) return `找不到帳戶「${value}」`
      if (account.id === row.transferTo) return '不能轉帳給同一個帳戶'
      return {
        accountId: account.id,
        categoryId:
          lineCategoryMode(account.id, row.transferTo, ctx) === 'none'
            ? null
            : row.categoryId,
      }
    }
    case 'outflow':
    case 'inflow': {
      const amount = evalAmount(value, ctx.minorUnits)
      if (amount === null) return '金額格式不對：可以輸入 1280 或 120*3'
      if (amount !== 0) {
        return { amount: column === 'outflow' ? -amount : amount }
      }
      const clears =
        (column === 'outflow' && row.amount < 0) ||
        (column === 'inflow' && row.amount > 0)
      return clears ? { amount: 0, estimate: false } : {}
    }
    case 'mode': {
      const mode = parseMode(value)
      if (!mode) return '預算方式是：不納入、到期月全額、平均攤提'
      return { budgetMode: mode }
    }
    case 'estimate':
      // Ticked with a key, never typed (ADR-107).
      return {}
  }
}

/** A line's rule in the one way rules are shown (ADR-084). */
export function ruleText(row: ScheduleRow): string {
  if (!row.rule) return row.source
  return describeRRule(row.rule, row.shift) ?? row.source
}

/** The text a cell editor starts with. */
export function scheduleCellText(
  row: ScheduleRow,
  column: ScheduleColumn,
  ctx: Context,
  nextShown: Occurrence | null,
): string {
  switch (column) {
    case 'rule':
      return ruleText(row)
    case 'next':
      return formatDate(nextShown?.nominal ?? row.start)
    case 'payee':
      return row.transferTo
        ? `@${ctx.accounts.get(row.transferTo)?.name ?? ''}`
        : row.payee
    case 'note':
      return row.note
    case 'category':
      return row.categoryId
        ? (ctx.categories.get(row.categoryId)?.path ?? '')
        : ''
    case 'account':
      return ctx.accounts.get(row.accountId)?.name ?? ''
    case 'outflow':
    case 'inflow':
      return scheduleAmountText(row, column, ctx.minorUnits, true)
    case 'mode':
      return modeLabels[row.budgetMode]
    case 'estimate':
      return ''
  }
}

/** The page column a server problem's field points at. */
export function scheduleProblemColumn(field: string): ScheduleColumn | null {
  if (field === 'amount') return 'outflow'
  if (field === 'date') return 'next'
  return (scheduleColumns as Array<string>).includes(field)
    ? (field as ScheduleColumn)
    : null
}

/**
 * `:schedule` on a register row (ADR-084): a monthly schedule on the row's
 * day of the month, like the row, starting after it (the row itself stays
 * an ordinary transaction) and never before tomorrow, so nothing is posted
 * at once. Days after the 28th become the month's last day, which every
 * month has. A message instead when the row cannot be one.
 */
export function scheduleFromRow(
  row: Row,
  id: string,
  today: string,
): { input: ScheduleInput; first: string } | string {
  if (row.locked === 'opening') return '期初餘額和餘額調整不能變成排程'
  if (row.splits || row.locked === 'foreign') {
    return '拆分的交易還不能變成排程'
  }
  if (row.amount === 0) return '金額是 0 的交易不能變成排程'
  const day = Number(row.date.slice(8, 10))
  const parsed = parseRule(
    day > 28 ? `每月 ${day} 日（小月月底）` : `每月 ${day} 日`,
  )
  if ('error' in parsed) return parsed.error
  const after = addDays(row.date, 1)
  const tomorrow = addDays(today, 1)
  const start = after > tomorrow ? after : tomorrow
  const first = nextOccurrences(parsed.rule, start, 'noShift', start, 1).at(0)
  if (!first) return '這個排程沒有任何一期'
  return {
    first: first.nominal,
    input: {
      id,
      source: describeRRule(parsed.rule, parsed.shift) ?? '',
      rule: parsed.rule,
      start: first.nominal,
      holidayShift: parsed.shift,
      payee: row.transferTo ? '' : row.payee.trim(),
      note: row.note.trim(),
      accountId: row.accountId,
      transferAccountId: row.transferTo,
      categoryId: row.categoryId,
      amount: row.amount,
      estimate: false,
      budgetMode: row.categoryId ? 'full' : 'notBudgeted',
      paused: false,
    },
  }
}

/** What `:installment N` does to a row (ADR-091). */
export interface InstallmentPlan {
  /** The row's new amount: the first instalment, with the remainder. */
  first: number
  /** Each later instalment. */
  each: number
  /** The schedule of the instalments still to come. */
  input: ScheduleInput
  /**
   * Instalments before the account's opening balance (`since`): its
   * balance holds them, so they are not posted (ADR-175).
   */
  past: number
  /** Instalments the schedule posts. */
  left: number
  /** Of those, the ones due by today: posted as soon as the plan is saved. */
  due: number
}

/**
 * Each period of a purchase of `total` (negative) in `n` (ADR-172): without
 * interest the total divided by `n`, rounded toward zero, the remainder on
 * the first, as Taiwanese banks bill it; with a yearly `rate` (percent) the
 * equal payment of principal and interest (本息平均攤還), rounded to the
 * minor unit. `paid` is what all periods come to.
 */
export function installmentAmounts(
  total: number,
  n: number,
  rate = 0,
): { first: number; each: number; paid: number } {
  if (rate <= 0) {
    const each = Math.trunc(total / n)
    return { first: total - each * (n - 1), each, paid: total }
  }
  const r = rate / 100 / 12
  const pay = Math.round((Math.abs(total) * r) / (1 - (1 + r) ** -n))
  const each = Math.sign(total) * pay
  return { first: each, each, paid: each * n }
}

/**
 * The 期數 and 年利率 cells read: the periods and the yearly rate, or why
 * not; no periods (count 0) takes the plan back (ADR-173).
 */
export function readInstallmentForm(
  values: Record<string, string>,
): { count: number; rate: number } | string {
  if (((values.count as string | undefined)?.trim() ?? '') === '')
    return { count: 0, rate: 0 }
  const count = Number(values.count)
  if (!Number.isInteger(count) || count < 2 || count > 120)
    return '期數是 2 到 120'
  const text = (values.rate as string | undefined)?.trim() ?? ''
  const rate = text === '' ? 0 : Number(text)
  if (!Number.isFinite(rate) || rate < 0 || rate > 100)
    return '年利率是 0 到 100 的數字，例如 6 或 0'
  return { count, rate }
}

/** What a plan comes to, for the status line: each period, all, the interest. */
export function installmentPreview(
  total: number,
  values: Record<string, string>,
  minorUnits: number,
): string {
  const read = readInstallmentForm(values)
  if (typeof read === 'string') return read
  if (read.count === 0) return '不分期：這筆改回全額'
  const { first, each, paid } = installmentAmounts(total, read.count, read.rate)
  const money = (n: number) => formatAmount(Math.abs(n), minorUnits)
  const periods =
    first === each
      ? `每期 ${money(each)}`
      : `第 1 期 ${money(first)}，之後每期 ${money(each)}`
  return paid === total
    ? `${periods}，共 ${money(paid)}`
    : `${periods}，共 ${money(paid)}（利息 ${money(paid - total)}）`
}

/** Why a row cannot be split into instalments, or null when it can (ADR-171). */
export function installmentBlocked(row: Row): string | null {
  if (row.planned) return '預定列不能分期'
  if (row.locked === 'opening') return '期初餘額和餘額調整不能分期'
  if (row.splits || row.locked === 'foreign') return '拆分的交易不能分期'
  if (row.transferTo) return '轉帳不能分期'
  if (row.amount >= 0) return '只有支出可以分期'
  return null
}

/**
 * `:installment N` on a purchase: the row becomes the first instalment
 * (the total divided by N, the remainder on it) and a monthly schedule on
 * its day holds the others (a day past the 28th falling on a shorter
 * month's last day, ADR-175). Periods before `since`, the account's opening
 * balance, are in that balance and count as paid; the others, past ones
 * included, are the schedule's, the past ones posted as soon as it is saved.
 * A message instead when the row cannot be split so.
 */
export function installmentPlan(
  row: Row,
  n: number,
  id: string,
  today: string,
  /** The plan's yearly rate, in percent (ADR-172); 0 without interest. */
  rate = 0,
  /** The account's opening balance date, if it has one (ADR-175). */
  since: string | null = null,
): InstallmentPlan | string {
  if (!Number.isInteger(n) || n < 2 || n > 120) return '期數是 2 到 120'
  const blocked = installmentBlocked(row)
  if (blocked) return blocked
  if (!(rate >= 0 && rate <= 100)) return '年利率是 0 到 100'
  const { first, each } = installmentAmounts(row.amount, n, rate)
  if (each === 0) return '金額太小，分不了這麼多期'
  const day = Number(row.date.slice(8, 10))
  const text = day > 28 ? `每月 ${day} 日（小月月底）` : `每月 ${day} 日`
  const parsed = parseRule(text)
  if ('error' in parsed) return parsed.error
  const later = nextOccurrences(
    parsed.rule,
    row.date,
    'noShift',
    addDays(row.date, 1),
    n - 1,
  ).map((o) => o.nominal)
  const coming = later.filter((d) => !since || d >= since)
  if (coming.length === 0) {
    return `${n} 期都在這個帳戶的期初餘額之前，已經算在餘額裡，不用建立排程`
  }
  const counted = parseRule(`${text}，共 ${coming.length} 次`)
  if ('error' in counted) return counted.error
  return {
    first,
    each,
    past: later.length - coming.length,
    left: coming.length,
    due: coming.filter((d) => d <= today).length,
    input: {
      id,
      source: describeRRule(counted.rule, counted.shift) ?? '',
      rule: counted.rule,
      start: coming[0],
      holidayShift: counted.shift,
      payee: row.payee.trim(),
      note: row.note.trim() || `分期（共 ${n} 期）`,
      accountId: row.accountId,
      transferAccountId: null,
      categoryId: row.categoryId,
      amount: each,
      estimate: false,
      budgetMode: 'full',
      paused: false,
      installmentOf: row.id,
      installmentTotal: row.amount,
      installmentCount: n,
      installmentRate: Math.round(rate * 10000),
    },
  }
}

/** The order pasted cells are applied in: the account first, the rule before the date. */
const pasteOrder: Array<ScheduleColumn> = [
  'account',
  'rule',
  'next',
  'payee',
  'note',
  'category',
  'outflow',
  'inflow',
  'estimate',
  'mode',
]

/**
 * Lines as spreadsheet cells (ADR-155): a header row, then each line as the
 * grid shows it, amounts as typed, so they paste into Excel and back.
 */
export function scheduleCells(
  rows: Array<ScheduleRow>,
  ctx: Context,
  nextShown: (row: ScheduleRow) => Occurrence | null,
): Array<Array<string>> {
  return [
    scheduleColumns.map((c) => scheduleLabels[c]),
    ...rows.map((row) =>
      scheduleColumns.map((c) =>
        c === 'estimate'
          ? row.estimate
            ? scheduleLabels.estimate
            : ''
          : scheduleCellText(row, c, ctx, nextShown(row)),
      ),
    ),
  ]
}

/**
 * Spreadsheet lines as new schedules (ADR-155): columns by a header row of
 * the grid's labels, else in the grid's order; each value read as typing it
 * in its cell would be. A line with a value that cannot be read is left out
 * and named in `problems` (1-based, counting the lines pasted).
 */
export function schedulesFromCells(
  lines: Array<Array<string>>,
  ctx: Context,
  today: string,
  fresh: () => ScheduleRow,
): {
  rows: Array<ScheduleRow>
  problems: Array<{ line: number; message: string }>
} {
  const labels = new Map(
    scheduleColumns.map((c) => [scheduleLabels[c], c] as const),
  )
  const head = lines[0] ?? []
  const named = head.length > 0 && head.every((t) => labels.has(t.trim()))
  const columns: Array<ScheduleColumn | undefined> = named
    ? head.map((t) => labels.get(t.trim()))
    : scheduleColumns
  const rows: Array<ScheduleRow> = []
  const problems: Array<{ line: number; message: string }> = []
  ;(named ? lines.slice(1) : lines).forEach((cells, i) => {
    let row = fresh()
    const values = new Map<ScheduleColumn, string>()
    cells.forEach((text, k) => {
      const c = columns[k]
      if (c && text.trim() !== '') values.set(c, text)
    })
    for (const c of pasteOrder) {
      const text = values.get(c)
      if (text === undefined) continue
      if (c === 'estimate') {
        row = { ...row, estimate: true }
        continue
      }
      const patch = schedulePatch(row, c, text, ctx, today)
      if (typeof patch === 'string') {
        problems.push({
          line: i + 1,
          message: `${scheduleLabels[c]}：${patch}`,
        })
        return
      }
      row = { ...row, ...patch }
    }
    rows.push(row)
  })
  return { rows, problems }
}

/**
 * What the occurrences still to come take out of the budget and bring in,
 * each a positive sum, and how many they are. A transfer with no category
 * only moves money (a card's payment) and is left out; one with a category
 * leaves its envelope (to an account outside the budget) and counts, as do
 * the parts with one of a payment of several lines (a loan's).
 */
export function comingTotals(
  occurrences: Array<
    Pick<
      Schemas['Occurrence'],
      'amount' | 'transferAccountId' | 'categoryId' | 'entries'
    >
  >,
): { count: number; out: number; in: number } {
  const totals = { count: 0, out: 0, in: 0 }
  for (const o of occurrences) {
    let amount = o.amount
    if (o.transferAccountId && !o.categoryId) {
      const parts = (o.entries ?? []).filter((e) => e.categoryId)
      if (parts.length === 0) continue
      amount = parts.reduce((sum, e) => sum + e.amount, 0)
    }
    totals.count++
    if (amount < 0) totals.out -= amount
    else totals.in += amount
  }
  return totals
}
