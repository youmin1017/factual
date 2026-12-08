/**
 * 和朋友分 on the phone (ADR-156, ADR-181): a quick entry made a shared
 * expense with a friend or a group, and the phone's form for the expenses
 * on their pages. The entry carries who paid and how it is divided as the
 * splitting pages keep it (`SplitRow`); it becomes a `SplitRow` checked by
 * `validateSplit` and sent as `toSplitInput` makes it, the choices and the
 * member lines come from `split-lines.ts`, so the phone has no rule of its
 * own. Pure, tested with node (`quick-split.test.ts`).
 */
import { amountInputValue } from './money.ts'
import { padValue } from './quick-entry.ts'
import {
  choiceOptions,
  choicePatch,
  choiceText,
  needsLines,
  splitLinePatch,
  splitLines,
} from './split-lines.ts'
import {
  lineLocked,
  needs,
  newSplitRow,
  toSplitInput,
  validateSplit,
} from './split.ts'
import type { EntryProblem, QuickEntry } from './quick-entry.ts'
import type { Context } from './register.ts'
import type { SplitLineField, SplitLineView } from './split-lines.ts'
import type { People, SharedExpenseInput, SplitRow } from './split.ts'

/** Whom an expense is shared with. */
export interface ShareScope {
  kind: 'friend' | 'group'
  id: string
}

/** What of a `SplitRow` says who paid and how it is divided. */
export type SplitWay = Pick<
  SplitRow,
  | 'payer'
  | 'paid'
  | 'settlement'
  | 'receiver'
  | 'method'
  | 'among'
  | 'amounts'
  | 'weights'
  | 'settles'
>

export interface SharedPart {
  scope: ShareScope
  way: SplitWay
}

function wayOf(row: SplitRow): SplitWay {
  return {
    payer: row.payer,
    paid: row.paid,
    settlement: row.settlement,
    receiver: row.receiver,
    method: row.method,
    among: row.among,
    amounts: row.amounts,
    weights: row.weights,
    settles: row.settles,
  }
}

/**
 * Make the entry a shared expense with `scope`: the caller paid and it is
 * divided equally, as a new line of the splitting pages starts. A transfer
 * is dropped (an expense has a payee), and an account off the budget too.
 */
export function shareWith(
  e: QuickEntry,
  scope: ShareScope,
  people: People,
  ctx: Context,
): QuickEntry {
  const fresh = newSplitRow(e.id, e.date, null, null, people)
  const account = e.accountId ? ctx.accounts.get(e.accountId) : null
  return {
    ...e,
    direction: 'out',
    transferTo: null,
    accountId: account?.onBudget && !account.closed ? e.accountId : null,
    shared: { scope, way: wayOf(fresh) },
  }
}

/** Back to a transaction of the caller's own. */
export function unshare(e: QuickEntry): QuickEntry {
  return { ...e, shared: null }
}

/**
 * The splitting pages' line the entry stands for. With `base`, the saved
 * expense it changes: its note stays (the entry's 說明 is the expense's
 * description).
 */
export function sharedRow(
  e: QuickEntry,
  people: People,
  ctx: Context,
  base: SplitRow | null = null,
): SplitRow | null {
  if (!e.shared) return null
  const start = base ?? newSplitRow(e.id, e.date, null, null, people)
  return {
    ...start,
    ...e.shared.way,
    id: e.id,
    date: e.date,
    payee: e.shared.way.settlement ? start.payee : e.payee.trim(),
    description: e.note.trim(),
    total: padValue(e.amount, ctx.minorUnits),
    categoryId: e.categoryId,
    accountId: e.accountId,
  }
}

/** The entry a saved expense is changed in on the phone. */
export function entryFromExpense(
  row: SplitRow,
  scope: ShareScope,
  minorUnits: number,
): QuickEntry {
  return {
    id: row.id,
    direction: 'out',
    amount: row.total === null ? '' : amountInputValue(row.total, minorUnits),
    payee: row.payee,
    transferTo: null,
    categoryId: row.categoryId,
    accountId: row.accountId,
    date: row.date,
    note: row.description,
    shared: { scope, way: wayOf(row) },
  }
}

/** Why a saved expense cannot be changed on the phone, or null. */
export function expenseLocked(row: SplitRow, people: People): string | null {
  const locked = lineLocked(row, people)
  if (locked) return locked
  if (row.foreign) return '外幣的分帳請在電腦上修改'
  if (row.settles) return '這是某一筆分帳的已還，請在電腦上修改'
  return null
}

/** What the caller still has to say: the account paid from, the category of their share. */
export function sharedNeeds(
  e: QuickEntry,
  people: People,
  ctx: Context,
): { account: boolean; category: boolean } {
  const row = sharedRow(e, people, ctx)
  return row ? needs(row, people) : { account: true, category: true }
}

/** The 誰付・怎麼分 text, and the choices to pick from. */
export function sharedChoice(
  e: QuickEntry,
  people: People,
  ctx: Context,
): { text: string; options: Array<string> } {
  const row = sharedRow(e, people, ctx)
  if (!row) return { text: '', options: [] }
  return { text: choiceText(row, people), options: choiceOptions(row, people) }
}

/** Pick a 誰付・怎麼分 choice; a string says why it cannot. */
export function chooseWay(
  e: QuickEntry,
  people: People,
  ctx: Context,
  text: string,
): QuickEntry | string {
  const row = sharedRow(e, people, ctx)
  if (!row || !e.shared) return e
  const patch = choicePatch(row, people, text)
  if (typeof patch === 'string') return patch
  const next = { ...row, ...patch }
  return {
    ...e,
    // A settlement has no category of the caller's.
    categoryId: next.settlement ? null : e.categoryId,
    shared: { ...e.shared, way: wayOf(next) },
  }
}

/**
 * The member lines to show under the choice: where parts or payments are
 * typed, and a group's equal split, whose members are switched in or out.
 */
export function sharedLines(
  e: QuickEntry,
  people: People,
  ctx: Context,
): Array<SplitLineView> {
  const row = sharedRow(e, people, ctx)
  if (!row || row.settlement) return []
  const show =
    needsLines(row, people) || (!people.friend && row.method === 'equal')
  return show ? splitLines(row, people, ctx.minorUnits) : []
}

/** Whether a member line's part is switched (in or out of an equal split) rather than typed. */
export function partToggles(e: QuickEntry): boolean {
  return e.shared?.way.method === 'equal'
}

/** A member line's value typed or switched; a string says why it cannot. */
export function setLine(
  e: QuickEntry,
  people: People,
  ctx: Context,
  member: string,
  field: SplitLineField,
  text: string,
): QuickEntry | string {
  const row = sharedRow(e, people, ctx)
  if (!row || !e.shared) return e
  const patch = splitLinePatch(row, people, member, field, text, ctx.minorUnits)
  if (typeof patch === 'string') return patch
  return { ...e, shared: { ...e.shared, way: wayOf({ ...row, ...patch }) } }
}

/** What keeps the shared expense from being saved, in the user's words. */
export function sharedProblem(
  e: QuickEntry,
  people: People,
  ctx: Context,
  base: SplitRow | null = null,
): EntryProblem | null {
  const row = sharedRow(e, people, ctx, base)
  if (!row) return null
  if (padValue(e.amount, ctx.minorUnits) === null && e.amount)
    return { field: 'amount', message: '看不懂這個金額' }
  const problem = validateSplit(row, ctx, people)
  if (!problem) return null
  const fields = {
    payee: 'payee',
    description: 'payee',
    amount: 'amount',
    split: 'split',
    account: 'account',
    category: 'category',
    date: 'date',
  } as const
  const field =
    problem.field && problem.field in fields
      ? fields[problem.field as keyof typeof fields]
      : null
  return { field, message: problem.message.replace(/（:sum[^）]*）/, '') }
}

/** What the expenses batch is sent; null while it has a problem. */
export function sharedInput(
  e: QuickEntry,
  people: People,
  ctx: Context,
  base: SplitRow | null = null,
): SharedExpenseInput | null {
  if (sharedProblem(e, people, ctx, base)) return null
  const row = sharedRow(e, people, ctx, base)
  return row ? toSplitInput(row, people) : null
}

/**
 * A settlement prefilled from who pays whom (`settleUp`): what the
 * friend's or group's page offers as 記還款.
 */
export function settlementEntry(
  id: string,
  date: string,
  scope: ShareScope,
  people: People,
  from: string,
  to: string,
  amount: number,
  minorUnits: number,
  accountId: string | null,
): QuickEntry {
  const fresh = newSplitRow(id, date, accountId, null, people)
  return {
    id,
    direction: from === people.me ? 'out' : 'in',
    amount: amountInputValue(amount, minorUnits),
    payee: '',
    transferTo: null,
    categoryId: null,
    accountId,
    date,
    note: '還款',
    shared: {
      scope,
      way: {
        ...wayOf(fresh),
        settlement: true,
        payer: from,
        receiver: to,
        method: 'exact',
      },
    },
  }
}

/** A new shared expense with `scope`, as a friend's or group's page starts one. */
export function newSharedEntry(
  id: string,
  date: string,
  scope: ShareScope,
  people: People,
): QuickEntry {
  const fresh = newSplitRow(id, date, null, null, people)
  return {
    id,
    direction: 'out',
    amount: '',
    payee: '',
    transferTo: null,
    categoryId: null,
    accountId: null,
    date,
    note: '',
    shared: { scope, way: wayOf(fresh) },
  }
}

/** What a member's balance says, in the user's words (positive: owed to them). */
export function balanceText(
  balance: number,
  people: People,
  money: (n: number) => string,
): string {
  if (balance === 0) return '已結清'
  const friend = people.friend
    ? (people.members.find((m) => m.id === people.friend)?.name ?? '對方')
    : null
  if (friend)
    return balance > 0
      ? `${friend}欠我 ${money(balance)}`
      : `我欠${friend} ${money(-balance)}`
  return balance > 0 ? `別人欠我 ${money(balance)}` : `我欠 ${money(-balance)}`
}
