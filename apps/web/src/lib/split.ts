import { amountInputValue, formatAmount } from './money.ts'
import { evalAmount, findCategory, formatDate, parseDate } from './register.ts'
import type { Schemas } from './api'
import type { Context } from './register.ts'

// Shared expenses with one friend (M12, ADR-106) or among a group's members
// (M13, ADR-115): the lines of their page, how its cells are written and
// read back, how a total is divided into shares the same way the server
// divides it (apps/api/internal/domain/ledger/split.go), each member's
// balance and who should pay whom to settle. With a friend the page is the
// two-person case: the friend's part is whatever the caller's leaves. Pure,
// tested with node.

export type Friend = Schemas['Friend']
export type Group = Schemas['Group']
export type SharedExpense = Schemas['SharedExpense']
export type SharedExpenseInput = Schemas['SharedExpenseInput']
export type SplitMethod = Schemas['SplitMethod']

export type SplitColumn =
  | 'date'
  | 'payee'
  | 'description'
  | 'amount'
  | 'split'
  | 'mine'
  | 'balance'
  | 'category'
  | 'account'
  | 'note'

export const splitColumns: Array<SplitColumn> = [
  'date',
  'payee',
  'description',
  'amount',
  'split',
  'mine',
  'balance',
  'category',
  'account',
  'note',
]

export const splitLabels: Record<SplitColumn, string> = {
  date: '日期',
  payee: '收付款對象',
  description: '說明',
  amount: '金額',
  split: '誰付・怎麼分',
  mine: '我的份',
  balance: '還欠',
  category: '類別',
  account: '帳戶',
  note: '備註',
}

/** Columns worked out from the others. */
export const derivedSplitColumns: ReadonlySet<SplitColumn> = new Set([
  'mine',
  'balance',
])

export interface Foreign {
  currency: string
  /** In that currency's minor units. */
  amount: number
}

export interface Member {
  id: string
  name: string
}

/** The people of a page. */
export interface People {
  /** The caller. */
  me: string
  /** Everyone who can take part, the caller first. */
  members: Array<Member>
  /** With one friend: the friend's id; null in a group. */
  friend: string | null
}

export interface SplitRow {
  id: string
  /** The saved expense; null for a line never saved. */
  base: SharedExpense | null
  deleted: boolean
  /** ISO date. */
  date: string
  /** Whom the money went to, the transactions' payee (ADR-162); a settlement's is the other one. */
  payee: string
  /** What it was; it goes into the transactions' notes. */
  description: string
  total: number | null
  foreign: Foreign | null
  /** Who paid: a member, or null when several did (`paid`). */
  payer: string | null
  /** What each paid when several did; with a friend only the caller's (the friend paid the rest). */
  paid: Record<string, number>
  /** A settlement: the payer pays the whole amount to the receiver. */
  settlement: boolean
  /** A settlement's receiver; with a friend null, the other one. */
  receiver: string | null
  method: SplitMethod
  /** equal: who shares (shown and sent in member order). */
  among: Array<string>
  /** exact: each one's share; with a friend only the caller's (the friend's is the rest). */
  amounts: Record<string, number>
  /** percent: each one's percentage (with a friend only the caller's); shares: each one's number. */
  weights: Record<string, number>
  categoryId: string | null
  accountId: string | null
  note: string
  /**
   * A settlement typed as 已還 on an expense's member line: that expense's
   * id (ADR-158); null otherwise.
   */
  settles: string | null
}

export type SplitRowStatus = 'clean' | 'new' | 'changed' | 'deleted'

/**
 * A new line with nothing typed in it but what it starts with (its date,
 * account, category and an equal split): `:w` leaves it out rather than
 * save an empty expense (ADR-166), as the register does (ADR-149).
 */
export function isBlankNewSplit(row: SplitRow): boolean {
  return (
    !row.base &&
    !row.settlement &&
    !row.payee.trim() &&
    !row.description.trim() &&
    row.total === null &&
    row.foreign === null &&
    !row.note.trim() &&
    row.method === 'equal' &&
    Object.keys(row.paid).length === 0 &&
    Object.keys(row.amounts).length === 0 &&
    Object.keys(row.weights).length === 0
  )
}

export interface SplitProblem {
  field: SplitColumn | null
  message: string
}

// ---------- people

/** People for a friend's page. */
export function friendPeople(me: string, friend: Friend): People {
  return {
    me,
    members: [
      { id: me, name: '我' },
      { id: friend.id, name: friend.displayName },
    ],
    friend: friend.id,
  }
}

/** People for a group's page: the caller first, then the others in the group's order. */
export function groupPeople(me: string, group: Group): People {
  return {
    me,
    members: [
      { id: me, name: '我' },
      ...group.members
        .filter((m) => m.userId !== me)
        .map((m) => ({ id: m.userId, name: m.displayName })),
    ],
    friend: null,
  }
}

/** How a member is called on the page: 我 for the caller. */
export function nameOf(people: People, id: string): string {
  if (id === people.me) return '我'
  return people.members.find((m) => m.id === id)?.name ?? '（已不在群組）'
}

/**
 * Why the caller may not change a saved line (ADR-128): someone else
 * recorded it and neither they nor the group's rule let the caller; null
 * when they may.
 */
export function lineLocked(row: SplitRow, people: People): string | null {
  if (!row.base || row.base.editable) return null
  return `${nameOf(people, row.base.recordedBy)} 記的分帳，你不能修改${
    people.friend ? '（對方沒有允許你修改）' : '（群組的規則不允許）'
  }`
}

/** 由 X 修改: who changed a line last, when not who recorded it (ADR-128). */
export function changedByText(row: SplitRow, people: People): string {
  const by = row.base?.updatedBy
  return by ? `由 ${nameOf(people, by)} 修改` : ''
}

/** The ids in member order; ids of people no longer members last. */
function inOrder(people: People, ids: Iterable<string>): Array<string> {
  const set = new Set(ids)
  const known = people.members.map((m) => m.id).filter((id) => set.has(id))
  const rest = [...set].filter((id) => !known.includes(id))
  return [...known, ...rest]
}

function friendOf(people: People): string | null {
  return people.friend
}

/** A settlement's receiver: its own, or with a friend the other one. */
export function receiverOf(row: SplitRow, people: People): string | null {
  if (row.receiver) return row.receiver
  const friend = friendOf(people)
  if (!friend || !row.payer) return null
  return row.payer === people.me ? friend : people.me
}

// ---------- dividing

/** Weights are kept to four decimals, as numeric(12, 4). */
export const WEIGHT_SCALE = 10000

export function scaledWeight(w: number): number | null {
  if (!Number.isFinite(w) || w < 0 || w >= 1e8) return null
  return Math.round(w * WEIGHT_SCALE)
}

/**
 * Splits total in proportion to weights by the largest remainder method:
 * the floor of each exact part, then the units left over to the largest
 * remainders, ties to the earlier weight.
 */
export function divide(total: number, weights: Array<number>): Array<number> {
  const sum = weights.reduce((a, w) => a + BigInt(w), 0n)
  const t = BigInt(total)
  const parts = weights.map((w) => (t * BigInt(w)) / sum)
  const rems = weights.map((w) => (t * BigInt(w)) % sum)
  let left = t - parts.reduce((a, p) => a + p, 0n)
  for (; left > 0n; left--) {
    let best = -1
    for (const [i, r] of rems.entries()) {
      if (weights[i] > 0 && (best < 0 || r > rems[best])) best = i
    }
    parts[best]++
    rems[best] = -1n
  }
  return parts.map(Number)
}

function roundWeight(w: number): number {
  return Math.round(w * WEIGHT_SCALE) / WEIGHT_SCALE
}

/** What each participant's weight is, in member order (percent and shares). */
function weightsOf(row: SplitRow, people: People): Array<[string, number]> {
  const friend = friendOf(people)
  if (friend && row.method === 'percent') {
    const mine = row.weights[people.me] as number | undefined
    if (mine === undefined) return []
    return [
      [people.me, mine],
      [friend, roundWeight(100 - mine)],
    ]
  }
  return inOrder(people, Object.keys(row.weights)).map((id) => [
    id,
    row.weights[id],
  ])
}

/** What each participant's exact share is, in member order. */
function amountsOf(
  row: SplitRow,
  people: People,
  total: number,
): Array<[string, number]> {
  const friend = friendOf(people)
  if (friend) {
    const mine = row.amounts[people.me] as number | undefined
    if (mine === undefined) return []
    return [
      [people.me, mine],
      [friend, total - mine],
    ]
  }
  return inOrder(people, Object.keys(row.amounts)).map((id) => [
    id,
    row.amounts[id],
  ])
}

/**
 * The expense's total: as typed, or in a group's 指定金額 with no total
 * typed, what the members' parts add up to (ADR-146). A typed total is
 * checked against the parts instead.
 */
export function totalOf(row: SplitRow, people: People): number | null {
  if (row.total !== null) return row.total
  if (row.settlement || friendOf(people) || row.method !== 'exact') return null
  const parts = Object.values(row.amounts)
  if (parts.length === 0) return null
  return parts.reduce((a, n) => a + n, 0)
}

/** What the typed parts add up to (指定金額), else what each paid (多人付). */
function partsSum(row: SplitRow, people: People): number | null {
  if (row.settlement || friendOf(people)) return null
  const sum = (r: Record<string, number>) => {
    const ns = Object.values(r)
    return ns.length === 0 ? null : ns.reduce((a, n) => a + n, 0)
  }
  const total = row.total
  const amounts = row.method === 'exact' ? sum(row.amounts) : null
  if (amounts !== null && amounts !== total) return amounts
  const paid = row.payer === null ? sum(row.paid) : null
  if (paid !== null && paid !== total) return paid
  return amounts ?? paid
}

/**
 * :sum: the expense's total set to what its parts add up to (a group's
 * 指定金額, else what each paid), or why it cannot.
 */
export function sumPatch(
  row: SplitRow,
  people: People,
): Pick<SplitRow, 'total'> | string {
  if (friendOf(people)) return '和朋友分帳時，兩個人的份本來就加起來等於金額'
  const sum = partsSum(row, people)
  if (sum === null)
    return ':sum 用在指定金額或多人付的分帳：把金額改成每個人填的總和'
  if (sum <= 0) return '每個人填的加起來要大於 0'
  return { total: sum }
}

/** Each participant's share, in member order, or null while it cannot be worked out. */
export function sharesOf(
  row: SplitRow,
  people: People,
): Map<string, number> | null {
  const total = totalOf(row, people)
  if (!total || total <= 0) return null
  if (row.settlement) {
    const receiver = receiverOf(row, people)
    if (!row.payer || !receiver || receiver === row.payer) return null
    return new Map([
      [row.payer, 0],
      [receiver, total],
    ])
  }
  switch (row.method) {
    case 'equal': {
      const ids = inOrder(people, row.among)
      if (ids.length === 0) return null
      const parts = divide(
        total,
        ids.map(() => 1),
      )
      return new Map(ids.map((id, i) => [id, parts[i]]))
    }
    case 'exact': {
      const parts = amountsOf(row, people, total)
      if (parts.length === 0 || parts.some(([, n]) => n < 0)) return null
      if (parts.reduce((s, [, n]) => s + n, 0) !== total) return null
      return new Map(parts)
    }
    default: {
      const parts = weightsOf(row, people)
      if (parts.length === 0) return null
      if (friendOf(people) && parts.length !== 2) return null
      const scaled = parts.map(([, w]) => scaledWeight(w))
      if (scaled.some((w) => w === null)) return null
      const ws = scaled as Array<number>
      const sum = ws.reduce((a, w) => a + w, 0)
      if (row.method === 'percent' && sum !== 100 * WEIGHT_SCALE) return null
      if (sum === 0) return null
      const split = divide(total, ws)
      return new Map(parts.map(([id], i) => [id, split[i]]))
    }
  }
}

/** What each payer paid, in member order, or null while it does not add up. */
export function paidBy(
  row: SplitRow,
  people: People,
): Map<string, number> | null {
  const total = totalOf(row, people)
  if (!total || total <= 0) return null
  if (row.payer) return new Map([[row.payer, total]])
  const friend = friendOf(people)
  if (friend) {
    const mine = row.paid[people.me] as number | undefined
    if (mine === undefined || mine <= 0 || mine >= total) return null
    return new Map([
      [people.me, mine],
      [friend, total - mine],
    ])
  }
  const parts = inOrder(people, Object.keys(row.paid))
    .map((id): [string, number] => [id, row.paid[id]])
    .filter(([, n]) => n !== 0)
  if (parts.length === 0 || parts.some(([, n]) => n < 0)) return null
  if (parts.reduce((s, [, n]) => s + n, 0) !== total) return null
  return new Map(parts)
}

/** What the caller paid. */
export function paidOf(row: SplitRow, people: People): number {
  return paidBy(row, people)?.get(people.me) ?? 0
}

/** The caller's share, or null while it cannot be worked out. */
export function myShareOf(row: SplitRow, people: People): number | null {
  const shares = sharesOf(row, people)
  return shares ? (shares.get(people.me) ?? 0) : null
}

/** How the line moves each member's balance: paid less share. */
export function effectsOf(
  row: SplitRow,
  people: People,
): Map<string, number> | null {
  if (row.deleted) return new Map()
  const shares = sharesOf(row, people)
  const paid = paidBy(row, people)
  if (!shares || !paid) return null
  const out = new Map<string, number>()
  for (const [id, n] of paid) out.set(id, (out.get(id) ?? 0) + n)
  for (const [id, n] of shares) out.set(id, (out.get(id) ?? 0) - n)
  return out
}

/** How the line moves the caller's friend or group account. */
export function effectOf(row: SplitRow, people: People): number | null {
  const effects = effectsOf(row, people)
  return effects ? (effects.get(people.me) ?? 0) : null
}

/** The caller's account balance after each line, oldest first. */
export function runningBalances(
  rows: Array<SplitRow>,
  people: People,
): Array<number> {
  const order = rows
    .map((r, i) => ({ r, i }))
    .toSorted((a, b) => a.r.date.localeCompare(b.r.date) || a.i - b.i)
  const out: Array<number> = Array.from({ length: rows.length }, () => 0)
  let balance = 0
  for (const { r, i } of order) {
    balance += effectOf(r, people) ?? 0
    out[i] = balance
  }
  return out
}

/**
 * Every member's balance over the lines: what they are owed (negative:
 * owe). Lines marked deleted count for nothing: they go at :w.
 */
export function memberBalances(
  rows: Array<SplitRow>,
  people: People,
): Map<string, number> {
  const out = new Map(people.members.map((m) => [m.id, 0]))
  for (const r of rows) {
    if (r.deleted) continue
    for (const [id, n] of effectsOf(r, people) ?? [])
      out.set(id, (out.get(id) ?? 0) + n)
  }
  return out
}

export interface Transfer {
  from: string
  to: string
  amount: number
}

/**
 * Who pays whom to settle the balances (ADR-037: a suggestion, the ledger
 * holds net positions): the largest debt is paid to the largest credit
 * until nothing is owed, so there are at most one fewer transfers than
 * people with a balance. Ties go to the earlier member.
 */
export function settleUp(
  balances: Map<string, number>,
  people: People,
): Array<Transfer> {
  const order = inOrder(people, balances.keys())
  const left = new Map(order.map((id) => [id, balances.get(id) ?? 0]))
  const out: Array<Transfer> = []
  const largest = (sign: 1 | -1) => {
    let best: string | null = null
    for (const id of order) {
      const n = (left.get(id) ?? 0) * sign
      if (n > 0 && (best === null || n > (left.get(best) ?? 0) * sign))
        best = id
    }
    return best
  }
  for (;;) {
    const debtor = largest(-1)
    const creditor = largest(1)
    if (!debtor || !creditor) return out
    const amount = Math.min(-(left.get(debtor) ?? 0), left.get(creditor) ?? 0)
    out.push({ from: debtor, to: creditor, amount })
    left.set(debtor, (left.get(debtor) ?? 0) + amount)
    left.set(creditor, (left.get(creditor) ?? 0) - amount)
  }
}

// ---------- rows

export function rowFromExpense(x: SharedExpense, people: People): SplitRow {
  const friend = friendOf(people)
  const settlement = x.kind === 'settlement'
  const payer = x.payers.length === 1 ? x.payers[0].userId : null
  const all = people.members.map((m) => m.id)
  const pick = (f: (s: SharedExpense['shares'][number]) => number | null) =>
    Object.fromEntries(
      x.shares.flatMap((s) => {
        const n = f(s)
        return n === null ? [] : [[s.userId, n]]
      }),
    ) as Record<string, number>
  const mine = x.shares.find((s) => s.userId === people.me)
  let amounts: Record<string, number> = {}
  let weights: Record<string, number> = {}
  if (!settlement && x.splitMethod === 'exact') {
    amounts = friend
      ? { [people.me]: mine?.amount ?? 0 }
      : pick((s) => s.amount)
  }
  if (!settlement && x.splitMethod === 'percent') {
    weights =
      friend && mine?.weight != null
        ? { [people.me]: mine.weight }
        : pick((s) => s.weight)
  }
  if (!settlement && x.splitMethod === 'shares') weights = pick((s) => s.weight)
  return {
    id: x.id,
    base: x,
    deleted: false,
    date: x.date,
    payee: x.payee,
    description: x.description,
    total: x.total,
    foreign: x.foreign
      ? { currency: x.foreign.currency, amount: x.foreign.amount }
      : null,
    payer,
    paid: payer
      ? {}
      : friend
        ? {
            [people.me]:
              x.payers.find((p) => p.userId === people.me)?.amount ?? 0,
          }
        : Object.fromEntries(x.payers.map((p) => [p.userId, p.amount])),
    settlement,
    receiver:
      settlement && !friend
        ? (x.shares.find((s) => s.amount > 0)?.userId ?? null)
        : null,
    method: settlement ? 'exact' : x.splitMethod,
    among:
      !settlement && x.splitMethod === 'equal'
        ? inOrder(
            people,
            x.shares.map((s) => s.userId),
          )
        : all,
    amounts,
    weights,
    categoryId: x.mine.categoryId,
    accountId: x.mine.accountId,
    note: x.note,
    settles: x.settles,
  }
}

export function newSplitRow(
  id: string,
  date: string,
  accountId: string | null,
  categoryId: string | null,
  people: People,
): SplitRow {
  return {
    id,
    base: null,
    deleted: false,
    date,
    payee: '',
    description: '',
    total: null,
    foreign: null,
    payer: people.me,
    paid: {},
    settlement: false,
    receiver: null,
    method: 'equal',
    among: people.members.map((m) => m.id),
    amounts: {},
    weights: {},
    categoryId,
    accountId,
    note: '',
    settles: null,
  }
}

/** What the caller needs to say: the account paid from or into, the category of their share. */
export function needs(
  row: SplitRow,
  people: People,
): { account: boolean; category: boolean } {
  if (row.settlement) {
    const me = people.me
    return {
      account: row.payer === me || receiverOf(row, people) === me,
      category: false,
    }
  }
  const share = myShareOf(row, people)
  return {
    account:
      row.payer === people.me ||
      (row.payer === null && (row.paid[people.me] ?? 0) > 0),
    category: share === null || share > 0,
  }
}

export function toSplitInput(
  row: SplitRow,
  people: People,
): SharedExpenseInput {
  const total = totalOf(row, people) ?? 0
  const friend = friendOf(people)
  const paid = paidBy(row, people)
  const payers = paid
    ? [...paid].map(([userId, amount]) => ({ userId, amount }))
    : row.payer
      ? [{ userId: row.payer, amount: total }]
      : inOrder(people, Object.keys(row.paid)).map((userId) => ({
          userId,
          amount: row.paid[userId],
        }))
  const need = needs(row, people)
  const input: SharedExpenseInput = {
    id: row.id,
    kind: row.settlement ? 'settlement' : 'expense',
    date: row.date,
    description: row.description.trim(),
    note: row.note.trim(),
    total,
    splitMethod: row.settlement ? 'exact' : row.method,
    payers,
    shares: [],
  }
  if (row.settlement) {
    const receiver = receiverOf(row, people)
    input.shares = receiver ? [{ userId: receiver }] : []
    if (row.settles) input.settles = row.settles
  } else {
    switch (row.method) {
      case 'equal':
        input.shares = inOrder(people, row.among).map((userId) => ({ userId }))
        break
      case 'exact':
        input.shares = amountsOf(row, people, total).map(
          ([userId, amount]) => ({ userId, amount }),
        )
        break
      default:
        input.shares = weightsOf(row, people).map(([userId, weight]) => ({
          userId,
          weight,
        }))
        if (friend && input.shares.length === 0)
          input.shares = [
            { userId: people.me, weight: 0 },
            { userId: friend, weight: 0 },
          ]
    }
  }
  // A settlement's transactions name the other one (ADR-162).
  if (!row.settlement && row.payee.trim()) input.payee = row.payee.trim()
  if (row.foreign) input.foreign = { ...row.foreign }
  if (need.account && row.accountId) input.accountId = row.accountId
  if (need.category && row.categoryId) input.categoryId = row.categoryId
  return input
}

export function splitStatus(row: SplitRow, people: People): SplitRowStatus {
  if (row.deleted) return 'deleted'
  if (!row.base) return 'new'
  return JSON.stringify(toSplitInput(row, people)) ===
    JSON.stringify(toSplitInput(rowFromExpense(row.base, people), people))
    ? 'clean'
    : 'changed'
}

export function validateSplit(
  row: SplitRow,
  ctx: Context,
  people: People,
): SplitProblem | null {
  if (row.deleted) return null
  const friend = friendOf(people)
  // A payee, what it was, or both (ADR-162); a settlement says what it was.
  if (!row.description.trim() && (row.settlement || !row.payee.trim()))
    return row.settlement
      ? { field: 'description', message: '請輸入說明，例如：還款' }
      : {
          field: 'payee',
          message: '請輸入收付款對象或說明，例如：鼎泰豐、晚餐',
        }
  const total = totalOf(row, people)
  if (!total || total <= 0)
    return {
      field: 'amount',
      message:
        !friend && !row.settlement && row.method === 'exact'
          ? '請輸入金額，或在成員列填每個人的份（金額就是總和）'
          : '請輸入金額',
    }
  if (row.settlement && !row.payer)
    return { field: 'split', message: '還款只有一個人付' }
  const money = (n: number) => formatAmount(n, ctx.minorUnits)
  const sum = partsSum(row, people)
  if (!friend && sum !== null && sum !== total)
    return {
      field: 'split',
      message: `${row.method === 'exact' && Object.keys(row.amounts).length > 0 ? '每個人的份' : '每個人付的'}加起來 ${money(sum)}，金額是 ${money(total)}（:sum 把金額改成總和）`,
    }
  if (!paidBy(row, people)) {
    return {
      field: 'split',
      message: friend
        ? '兩個人都有付時，我付的要大於 0、小於總額'
        : '每個人付的要加起來等於總額',
    }
  }
  if (!sharesOf(row, people)) {
    return {
      field: 'split',
      message: row.settlement
        ? '還給誰？要是另一位成員'
        : row.method === 'percent'
          ? '比例要加起來 100%'
          : row.method === 'exact'
            ? friend
              ? '我的份要在 0 和總額之間'
              : '每個人的份要加起來等於總額'
            : row.method === 'equal'
              ? '至少要有一個人分'
              : '請輸入每個人的份數',
    }
  }
  const need = needs(row, people)
  if (need.account) {
    if (!row.accountId)
      return {
        field: 'account',
        message: row.settlement ? '錢進或出哪個帳戶？' : '我從哪個帳戶付的？',
      }
    const a = ctx.accounts.get(row.accountId)
    if (!a || !a.onBudget || a.closed)
      return { field: 'account', message: '要選預算內、沒有關閉的帳戶' }
  }
  if (need.category && !row.categoryId)
    return { field: 'category', message: '我的份要記在哪個類別？' }
  return null
}

// ---------- cells

/** Minor units of currencies amounts are kept in (as MinorUnits on the server). */
const wholeCurrencies = new Set([
  'TWD',
  'JPY',
  'KRW',
  'VND',
  'CLP',
  'ISK',
  'HUF',
])

export function currencyUnits(code: string): number {
  return wholeCurrencies.has(code) ? 0 : 2
}

function amountText(n: number, minorUnits: number): string {
  return amountInputValue(n, minorUnits)
}

/** What a cell's editor starts with (the 誰付・怎麼分 cell's is in split-lines.ts). */
export function splitCellText(
  row: SplitRow,
  column: SplitColumn,
  ctx: Context,
): string {
  const money = (n: number | null) =>
    n === null ? '' : amountText(n, ctx.minorUnits)
  switch (column) {
    case 'date':
      return formatDate(row.date)
    case 'payee':
      return row.payee
    case 'description':
      return row.description
    case 'amount':
      return money(row.total)
    case 'category':
      return row.categoryId
        ? (ctx.categories.get(row.categoryId)?.path ?? '')
        : ''
    case 'account':
      return row.accountId ? (ctx.accounts.get(row.accountId)?.name ?? '') : ''
    case 'note':
      return row.note
    default:
      return ''
  }
}

/** What an amount cell says: the total, in the budget's currency. */
export function parseTotal(
  text: string,
  minorUnits: number,
): Pick<SplitRow, 'total'> | string {
  const s = text.trim()
  if (s === '') return { total: null }
  const n = evalAmount(s, minorUnits)
  if (n === null) return '金額格式不對：可以輸入 2400 或 1200*2'
  if (n <= 0) return '金額要大於 0'
  return { total: n }
}

export function splitPatch(
  column: SplitColumn,
  text: string,
  ctx: Context,
  today: Date,
  /** The date the cell had, whose year `12/05` keeps (ADR-168). */
  base?: string | null,
): Partial<SplitRow> | string {
  const value = text.trim()
  switch (column) {
    case 'date': {
      const date = parseDate(value, today, base)
      if (!date) return '看不懂這個日期：可以輸入 11/5、5、t（今天）或 -1'
      return { date }
    }
    case 'payee':
      if ([...value].length > 64) return '收付款對象最多 64 個字'
      return { payee: value }
    case 'description':
      if ([...value].length > 200) return '說明最多 200 個字'
      return { description: value }
    case 'amount':
      return parseTotal(value, ctx.minorUnits)
    case 'category': {
      if (!value) return { categoryId: null }
      const found = findCategory(value, ctx.categories.values())
      if (!found) return `找不到類別「${value}」：請從清單選，或輸入完整路徑`
      return { categoryId: found.id }
    }
    case 'account': {
      if (!value) return { accountId: null }
      const usable = [...ctx.accounts.values()].filter(
        (a) => a.onBudget && !a.closed,
      )
      const found =
        usable.find((a) => a.name === value) ??
        (() => {
          const near = usable.filter((a) => a.name.includes(value))
          return near.length === 1 ? near[0] : undefined
        })()
      if (!found) return `找不到預算內的帳戶「${value}」`
      return { accountId: found.id }
    }
    case 'note':
      if ([...value].length > 1000) return '備註最多 1000 個字'
      return { note: value }
    default:
      return '這一欄是算出來的'
  }
}

/** The page's column for a problem the server reported. */
export function splitProblemColumn(field: string): SplitColumn | null {
  switch (field) {
    case 'payers':
    case 'shares':
    case 'kind':
      return 'split'
    default:
      return (splitColumns as Array<string>).includes(field)
        ? (field as SplitColumn)
        : null
  }
}

/** zh-TW messages for the problems the server reports per expense. */
export const splitProblemMessages: Record<string, string> = {
  description_required: '請輸入收付款對象或說明',
  too_long: '內容太長',
  invalid_amount: '金額要大於 0',
  invalid_kind: '分法看不懂',
  invalid_split: '分法看不懂',
  invalid_payers: '付款的人要是成員，每人一次，金額大於 0',
  payers_total: '付的錢要加起來等於總額',
  invalid_shares: '分攤的人要是成員，每人一次；還款要還給另一位成員',
  invalid_settles: '已還的那一筆分帳不在這裡，或已經刪除',
  shares_total: '每個人的份要加起來等於總額',
  percent_total: '比例要加起來 100%',
  account_required: '要選錢進出的帳戶',
  unknown_account: '帳戶不存在',
  account_not_on_budget: '要選預算內、沒有關閉的帳戶',
  category_required: '我的份要記在哪個類別？',
  unknown_category: '類別不存在',
  not_found: '找不到這筆分帳，可能已在別處刪除',
  not_recorder: '只有記這筆分帳的人能修改',
  not_allowed: '你不能修改這筆分帳：記錄的人沒有允許你，或群組的規則不允許',
  duplicate_id: '這筆分帳重複出現',
}

// ---------- the line in words

/** The cursor's line in a sentence: who paid, who owes what. */
export function describeLine(
  row: SplitRow,
  people: People,
  minorUnits: number,
): string | null {
  const shares = sharesOf(row, people)
  const effects = effectsOf(row, people)
  const total = totalOf(row, people)
  if (!shares || !effects || !total) return null
  const money = (n: number) => formatAmount(n, minorUnits)
  const friend = friendOf(people)
  const parts: Array<string> = []
  if (friend) {
    const who = nameOf(people, friend)
    if (row.settlement) {
      return row.payer === people.me
        ? `我還 ${who} ${money(total)}`
        : `${who} 還我 ${money(total)}`
    }
    const effect = effects.get(people.me) ?? 0
    parts.push(
      `我的份 ${money(shares.get(people.me) ?? 0)}，${who} 的份 ${money(shares.get(friend) ?? 0)}`,
    )
    if (effect > 0) parts.push(`${who} 欠我 ${money(effect)}`)
    else if (effect < 0) parts.push(`我欠 ${who} ${money(-effect)}`)
    else parts.push('沒有誰欠誰')
  } else if (row.settlement && row.payer) {
    const to = receiverOf(row, people)
    return `${nameOf(people, row.payer)} 還 ${to ? nameOf(people, to) : '?'} ${money(total)}`
  } else {
    parts.push(
      [...shares]
        .map(([id, n]) => `${nameOf(people, id)} ${money(n)}`)
        .join('、'),
    )
    const effect = effects.get(people.me) ?? 0
    if (effect > 0) parts.push(`群組欠我 ${money(effect)}`)
    else if (effect < 0) parts.push(`我欠群組 ${money(-effect)}`)
    else if (!shares.has(people.me) && !paidBy(row, people)?.has(people.me))
      parts.push('與我無關')
    else parts.push('我不欠也不被欠')
  }
  if (row.foreign) {
    parts.push(
      `原本 ${row.foreign.currency} ${formatAmount(
        row.foreign.amount,
        currencyUnits(row.foreign.currency),
      )}`,
    )
  }
  return parts.join(' · ')
}

/** A balance with a friend in words: 他欠我 300、我欠他 300、已結清. */
export function balanceText(
  balance: number,
  friendName: string,
  minorUnits: number,
): string {
  const money = formatAmount(Math.abs(balance), minorUnits)
  if (balance > 0) return `${friendName} 欠我 ${money}`
  if (balance < 0) return `我欠 ${friendName} ${money}`
  return '已結清'
}

/** A member's balance in a group in words: 被欠 300、欠 300、已結清. */
export function memberBalanceText(balance: number, minorUnits: number): string {
  const money = formatAmount(Math.abs(balance), minorUnits)
  if (balance > 0) return `被欠 ${money}`
  if (balance < 0) return `欠 ${money}`
  return '已結清'
}

export function dateText(iso: string): string {
  return formatDate(iso)
}
