import { amountInputValue, formatAmount } from './money.ts'
import { evalAmount, formatDate } from './register.ts'
import {
  derivedSplitColumns,
  effectsOf,
  lineLocked,
  memberBalances,
  nameOf,
  needs,
  newSplitRow,
  paidBy,
  receiverOf,
  sharesOf,
  splitCellText,
  splitColumns,
  splitLabels,
  splitPatch,
  totalOf,
} from './split.ts'
import type { Context } from './register.ts'
import type { People, SplitColumn, SplitMethod, SplitRow } from './split.ts'

// How a shared expense is split (ADR-142, ADR-144). One cell says who paid
// and how it is divided, picked from a list: 我付・平分, 小明付・全算我,
// 我付・指定金額, 小明還我... With a friend there is no 多人付, and 全算
// (the other one bears all of it) is a choice of its own, kept as 100% and
// 0% so that it stays right when the total changes. Where the parts are
// typed (指定金額, 比例, 份數, a group's members in or out of 平分, what
// each paid when several did), they are lines under the expense's line
// (ADR-110), one per member, each with one cell to type in: the part under
// 誰付・怎麼分, and what they paid under 金額 when several paid or the parts
// are typed. 指定金額, 比例 and 份數 are choices without a payer (ADR-145,
// ADR-146): who paid is typed in the lines' 金額 cells, and picking one
// keeps who paid. A group's 指定金額 with no total typed totals its parts.
// With a friend only the caller's amount,
// percentage and payment are kept (the friend's are the rest), but either
// line may be typed: the friend's sets the caller's to the rest of the
// total, or of 100%.
// Whether the parts add up is checked at :w (validateSplit), as any other
// problem. Under 還欠, 帳戶 and 日期 a member line also says what that
// member still owes on it and what they paid back of it (已還, ADR-158,
// ADR-159): a settlement of its own, linked to the expense, which typing
// there adds, changes or removes, and which is shown there rather than as
// a line of its own (ADR-160). Pure, tested with node.

/** A member line's editable cells: what they paid, their part. */
export type SplitLineField = 'paid' | 'part'

/** What a member line shows. */
export interface SplitLineView {
  member: string
  name: string
  /** What they paid; shown only when several paid. */
  paid: string
  showPaid: boolean
  part: string
  /** What their share comes to; shown when it is not the part itself. */
  share: string
  showShare: boolean
  /** What an empty cell says, muted: what to type there. */
  paidHint: string
  partHint: string
}

const methodLabels: Record<SplitMethod, string> = {
  equal: '平分',
  exact: '指定金額',
  percent: '比例',
  shares: '份數',
}

/** How a choice divides: a method, or the other one bears all (with a friend). */
type Way = SplitMethod | 'all'

const DOT = '・'
const SEVERAL = '多人付'

function friendOf(people: People): string | null {
  return people.friend
}

/** The members a line lists, in member order. */
export function lineMembers(people: People): Array<string> {
  return people.members.map((m) => m.id)
}

/**
 * Whether the other one bears all of it: with a friend, the payer's part
 * is 0% (我付・全算小明, 小明付・全算我).
 */
function bearsAll(row: SplitRow, people: People): boolean {
  const friend = friendOf(people)
  if (!friend || row.settlement || row.method !== 'percent') return false
  const mine = row.weights[people.me] as number | undefined
  return (
    (row.payer === people.me && mine === 0) ||
    (row.payer === friend && mine === 100)
  )
}

function wayText(people: People, payer: string | null, way: Way): string {
  if (way !== 'all') return methodLabels[way]
  const friend = friendOf(people) ?? ''
  return `全算${nameOf(people, payer === people.me ? friend : people.me)}`
}

function payerWord(people: People, payer: string | null): string {
  return payer === null ? SEVERAL : `${nameOf(people, payer)}付`
}

function settlementText(people: People, from: string, to: string): string {
  return `${nameOf(people, from)}還${nameOf(people, to)}`
}

/** The 誰付・怎麼分 cell's text. */
export function choiceText(row: SplitRow, people: People): string {
  if (row.settlement) {
    const to = receiverOf(row, people)
    if (!row.payer) return '還款'
    return to
      ? settlementText(people, row.payer, to)
      : `${nameOf(people, row.payer)}還款`
  }
  const who = payerWord(people, row.payer)
  // Where the parts are typed, who paid is in the lines (ADR-145, ADR-146).
  if (row.method !== 'equal' && !bearsAll(row, people))
    return methodLabels[row.method]
  if (bearsAll(row, people))
    return `${who}${DOT}${wayText(people, row.payer, 'all')}`
  if (row.method === 'equal' && !friendOf(people)) {
    const n = row.among.length
    if (n > 0 && n < people.members.length) return `${who}${DOT}${n} 人平分`
  }
  return `${who}${DOT}${methodLabels[row.method]}`
}

/** The choices, each with what it does to the line. */
function choices(
  row: SplitRow,
  people: People,
): Array<[string, () => Partial<SplitRow>]> {
  const friend = friendOf(people)
  const everyone = lineMembers(people)
  const out: Array<[string, () => Partial<SplitRow>]> = []
  // With a friend: 我付・平分, 我付・全算小明, then the friend's, then the rest.
  const payers: Array<string | null> = [...everyone]
  // 多人付 only in a group, or on a line that already has it.
  if (!friend || (row.payer === null && !row.settlement)) payers.push(null)
  const first: Array<Way> = friend ? ['equal', 'all'] : ['equal']
  for (const payer of payers)
    for (const way of first)
      if (!(way === 'all' && payer === null))
        out.push([
          `${payerWord(people, payer)}${DOT}${wayText(people, payer, way)}`,
          () => expensePatch(row, people, payer, way),
        ])
  // The parts' methods keep who paid; it is typed in the lines' 金額 cells.
  const keep = row.settlement ? people.me : row.payer
  for (const way of ['exact', 'percent', 'shares'] as const)
    out.push([methodLabels[way], () => expensePatch(row, people, keep, way)])
  for (const from of everyone)
    for (const to of everyone)
      if (from !== to)
        out.push([
          settlementText(people, from, to),
          () => ({
            settlement: true,
            payer: from,
            paid: {},
            receiver: to,
            method: 'exact',
            among: everyone,
            amounts: {},
            weights: {},
          }),
        ])
  return out
}

/**
 * 小明付・指定金額 and the like still read as typed, though not listed: the
 * method with that payer.
 */
function aliases(
  row: SplitRow,
  people: People,
): Array<[string, () => Partial<SplitRow>]> {
  const payers: Array<string | null> = lineMembers(people)
  if (!friendOf(people)) payers.push(null)
  return payers.flatMap((payer) =>
    (['exact', 'percent', 'shares'] as const).map(
      (way): [string, () => Partial<SplitRow>] => [
        `${payerWord(people, payer)}${DOT}${methodLabels[way]}`,
        () => expensePatch(row, people, payer, way),
      ],
    ),
  )
}

/** The 誰付・怎麼分 cell's choices. */
export function choiceOptions(row: SplitRow, people: People): Array<string> {
  return choices(row, people).map(([text]) => text)
}

/** What picking in the 誰付・怎麼分 cell does, or why it cannot. */
export function choicePatch(
  row: SplitRow,
  people: People,
  text: string,
): Partial<SplitRow> | string {
  const key = (t: string) => t.replace(/[\s・·.]/g, '')
  const value = key(text)
  if (value === key(choiceText(row, people))) return {}
  const found =
    choices(row, people).find(([t]) => key(t) === value) ??
    aliases(row, people).find(([t]) => key(t) === value)
  if (!found) return '請從清單選，例如：我付・平分、小明付・全算我、我還小明'
  return found[1]()
}

/**
 * An expense paid by `payer` (null: several) and divided `way`. Parts
 * already typed stay when only the payer changes; a method chosen anew
 * starts from its default (with a friend, half each; shares one each).
 */
function expensePatch(
  row: SplitRow,
  people: People,
  payer: string | null,
  way: Way,
): Partial<SplitRow> {
  const friend = friendOf(people)
  const everyone = lineMembers(people)
  const was = row.settlement ? null : bearsAll(row, people) ? 'all' : row.method
  const patch: Partial<SplitRow> = {
    settlement: false,
    receiver: null,
    settles: null,
    payer,
    paid:
      payer === null && row.payer === null && !row.settlement ? row.paid : {},
  }
  if (way === 'all') {
    // The payer's part is nothing: the other one bears all of it.
    return {
      ...patch,
      method: 'percent',
      among: everyone,
      amounts: {},
      weights: { [people.me]: payer === people.me ? 0 : 100 },
    }
  }
  if (was === way) return patch
  const half = row.total === null ? null : Math.floor(row.total / 2)
  return {
    ...patch,
    method: way,
    among: everyone,
    amounts:
      friend && way === 'exact' && half !== null ? { [people.me]: half } : {},
    weights:
      way === 'shares'
        ? Object.fromEntries(everyone.map((id) => [id, 1]))
        : friend && way === 'percent'
          ? { [people.me]: 50 }
          : {},
  }
}

/**
 * Whether an expense has member lines to show under it: every expense,
 * since what each has paid back (已還) is typed there even where the parts
 * are not.
 */
export function hasLines(row: SplitRow, _people: People): boolean {
  return !row.settlement
}

/** Whether the lines under an expense need filling in for it to be saved. */
export function needsLines(row: SplitRow, people: People): boolean {
  if (row.settlement || bearsAll(row, people)) return false
  return (
    row.payer === null || row.method === 'exact' || row.method === 'percent'
  )
}

/** The member's part as its cell says it. */
function partOf(
  row: SplitRow,
  people: People,
  id: string,
  minorUnits: number,
): string {
  const friend = friendOf(people)
  switch (row.method) {
    case 'equal':
      return row.among.includes(id) ? '分' : '不分'
    case 'exact':
      if (friend && id === friend) return ''
      return id in row.amounts ? formatAmount(row.amounts[id], minorUnits) : ''
    case 'percent':
      if (friend && id === friend) return ''
      return id in row.weights ? `${row.weights[id]}%` : ''
    case 'shares':
      return id in row.weights ? String(row.weights[id]) : ''
  }
}

/**
 * Whether what each paid is typed in the lines: when several paid, and with
 * a friend wherever the parts are typed (the choice says no payer).
 */
function paidInLines(row: SplitRow, people: People): boolean {
  if (row.settlement) return false
  if (row.payer === null) return true
  return row.method !== 'equal' && !bearsAll(row, people)
}

/**
 * What a member is said to have paid: as typed, also while the payments do
 * not add up yet (members are filled one by one, checked at :w); null where
 * nothing says.
 */
function paidAmount(row: SplitRow, people: People, id: string): number | null {
  const friend = friendOf(people)
  const valid = paidBy(row, people)
  if (valid) return valid.get(id) ?? (friend ? 0 : null)
  const total = totalOf(row, people)
  if (row.payer !== null) return row.payer === id ? total : null
  if (friend) {
    const mine = row.paid[people.me] as number | undefined
    if (mine === undefined) return null
    if (id === people.me) return mine
    return total === null ? null : total - mine
  }
  return id in row.paid ? row.paid[id] : null
}

function amountText(n: number | null, minorUnits: number): string {
  return n === null ? '' : formatAmount(n, minorUnits)
}

/** The member lines of an expense line. */
export function splitLines(
  row: SplitRow,
  people: People,
  minorUnits: number,
): Array<SplitLineView> {
  const shares = sharesOf(row, people)
  const friend = friendOf(people)
  const several = paidInLines(row, people)
  return lineMembers(people).map((id) => {
    let part = partOf(row, people, id, minorUnits)
    // A friend's part is the rest of the caller's.
    if (friend === id && (row.method === 'exact' || row.method === 'percent')) {
      // The caller may not have typed theirs yet.
      const mine = (
        row.method === 'exact' ? row.amounts[people.me] : row.weights[people.me]
      ) as number | undefined
      if (mine !== undefined && row.method === 'percent')
        part = `${Math.round((100 - mine) * 100) / 100}%`
      else if (mine !== undefined && row.total !== null)
        part = formatAmount(row.total - mine, minorUnits)
    }
    return {
      member: id,
      name: nameOf(people, id),
      paid: several ? amountText(paidAmount(row, people, id), minorUnits) : '',
      showPaid: several,
      part,
      share: shares?.has(id)
        ? formatAmount(shares.get(id) ?? 0, minorUnits)
        : '',
      showShare: row.method !== 'exact',
      paidHint: several ? '付了' : '',
      partHint: { equal: '', exact: '金額', percent: '%', shares: '份數' }[
        row.method
      ],
    }
  })
}

/** Why a member line's cell cannot change, or null. */
export function splitLineLocked(
  row: SplitRow,
  people: People,
  _member: string,
  field: SplitLineField,
): string | null {
  const friend = friendOf(people)
  if (field === 'paid') {
    if (!paidInLines(row, people))
      return `${payerWord(people, row.payer)}全部：要改在這一筆的「誰付・怎麼分」選`
    return null
  }
  if (friend && row.method === 'equal') return '兩個人平分'
  return null
}

/** The text a cell starts with when edited. */
export function splitLineText(
  row: SplitRow,
  people: People,
  member: string,
  field: SplitLineField,
  minorUnits: number,
): string {
  const view = splitLines(row, people, minorUnits).find(
    (l) => l.member === member,
  )
  if (!view) return ''
  if (field === 'paid') return view.paid
  return view.part.replace(/%$/, '')
}

/** Whether a cell is switched rather than typed: a member in or out of an equal split. */
export function splitLineToggles(
  row: SplitRow,
  field: SplitLineField,
): boolean {
  return field === 'part' && row.method === 'equal'
}

/** What a cell's value does to the line, or why it cannot. */
export function splitLinePatch(
  row: SplitRow,
  people: People,
  member: string,
  field: SplitLineField,
  text: string,
  minorUnits: number,
): Partial<SplitRow> | string {
  const locked = splitLineLocked(row, people, member, field)
  if (locked) return locked
  const value = text.trim()
  if (friendOf(people)) {
    const rest = friendPatch(row, people, member, field, value, minorUnits)
    if (rest) return rest
  }
  if (field === 'paid') {
    const total = totalOf(row, people)
    const payer = row.payer
    // One who paid it all paid the total; what another is said to have
    // paid comes off theirs.
    const paid =
      payer === null
        ? { ...row.paid }
        : total !== null
          ? { [payer]: total }
          : {}
    if (value === '') delete paid[member]
    else {
      const n = evalAmount(value, minorUnits)
      if (n === null || n < 0) return '付了多少？例如 300 或 120+80'
      paid[member] = n
    }
    if (payer !== null && member !== payer && total !== null) {
      const others = Object.entries(paid)
        .filter(([id]) => id !== payer)
        .reduce((a, [, n]) => a + n, 0)
      paid[payer] = Math.max(0, total - others)
    }
    // One who paid it all is the payer.
    const ids = Object.keys(paid).filter((id) => paid[id] > 0)
    if (ids.length === 1 && total !== null && paid[ids[0]] === total)
      return { payer: ids[0], paid: {} }
    return {
      payer: null,
      paid: Object.fromEntries(Object.entries(paid).filter(([, n]) => n > 0)),
    }
  }
  switch (row.method) {
    case 'equal': {
      const among = row.among.includes(member)
        ? row.among.filter((id) => id !== member)
        : lineMembers(people).filter(
            (id) => id === member || row.among.includes(id),
          )
      return { among }
    }
    case 'exact': {
      const amounts = { ...row.amounts }
      if (value === '') delete amounts[member]
      else {
        const n = evalAmount(value, minorUnits)
        if (n === null || n < 0) return '份是多少？例如 300'
        amounts[member] = n
      }
      return { amounts }
    }
    case 'percent':
    case 'shares': {
      const weights = { ...row.weights }
      if (value === '') delete weights[member]
      else {
        const n = Number(value.replace(/%$/, ''))
        if (!Number.isFinite(n) || n < 0)
          return row.method === 'percent' ? '比例是 0 到 100' : '份數不能是負的'
        if (row.method === 'percent' && n > 100) return '比例是 0 到 100'
        weights[member] = n
      }
      return { weights }
    }
  }
}

/**
 * With a friend, the caller's amount, percentage or payment from what is
 * typed on either line (the other one's is the rest); null where the cell
 * is not one of those.
 */
function friendPatch(
  row: SplitRow,
  people: People,
  member: string,
  field: SplitLineField,
  value: string,
  minorUnits: number,
): Partial<SplitRow> | string | null {
  const mine = member === people.me
  if (field === 'part' && row.method === 'percent') {
    if (value === '') return { weights: {} }
    const n = Number(value.replace(/%$/, ''))
    if (!Number.isFinite(n) || n < 0 || n > 100) return '比例是 0 到 100'
    return {
      weights: { [people.me]: mine ? n : Math.round((100 - n) * 100) / 100 },
    }
  }
  if (field === 'part' && row.method !== 'exact') return null
  if (value === '')
    return field === 'part' ? { amounts: {} } : { payer: null, paid: {} }
  const n = evalAmount(value, minorUnits)
  if (n === null || n < 0)
    return field === 'part'
      ? '份是多少？例如 300'
      : '付了多少？例如 300 或 120+80'
  if (!mine && row.total === null) return '先填這一筆的金額，才算得出我的'
  if (row.total !== null && n > row.total) return '超過這一筆的金額了'
  const own = mine ? n : (row.total ?? 0) - n
  if (field === 'part') return { amounts: { [people.me]: own } }
  // One who paid it all is the payer.
  if (row.total !== null && own === row.total)
    return { payer: people.me, paid: {} }
  if (row.total !== null && own === 0) return { payer: people.friend, paid: {} }
  return { payer: null, paid: { [people.me]: own } }
}

/** How a typed amount stands against what it should come to. */
export type Tally = 'short' | 'over' | 'even' | null

/**
 * The 合計 line under a group expense's member lines (ADR-147): shown
 * only; a total the parts say is offered in the expense's 金額 cell.
 */
export interface SplitFooterView {
  /** What each paid, against the total (-300, +100, or the total when it adds up); empty when one paid it all. */
  paid: string
  paidTally: Tally
  /** The sums behind `paid`, for its tooltip. */
  paidTitle: string
  /** The parts (指定金額, 比例), against the total or 100%. */
  part: string
  partTally: Tally
  partTitle: string
  /** The total the parts say (:sum), when the typed one is not it. */
  fix: number | null
  /** What `fix` adds up: the members' parts, or what each paid. */
  fixFrom: 'parts' | 'paid' | null
}

/**
 * A group expense's 合計 line: what is left to fill in as members are
 * typed, and the total to set when the parts say another one. Null where
 * nothing per member adds up (with a friend the two sides always do).
 */
export function splitFooter(
  row: SplitRow,
  people: People,
  minorUnits: number,
): SplitFooterView | null {
  if (friendOf(people) || row.settlement) return null
  const several = row.payer === null
  const exact = row.method === 'exact'
  const percent = row.method === 'percent'
  if (!several && !exact && !percent) return null
  const sum = (r: Record<string, number>) =>
    Object.values(r).reduce((a, n) => a + n, 0)
  const money = (n: number) => formatAmount(n, minorUnits)
  // Short enough for its column (-1,850, +100, or the sum itself when it
  // adds up); the sums in the tooltip.
  type Shown = [string, Tally, string]
  const tally = (
    have: number,
    want: number | null,
    show: (n: number) => string,
    of: string,
  ): Shown => {
    const title = `${of}加起來 ${show(have)}`
    if (want === null) return [show(have), null, title]
    const against = `${title}，要 ${show(want)}`
    if (have === want) return [show(have), 'even', against]
    return have < want
      ? [`-${show(want - have)}`, 'short', against]
      : [`+${show(have - want)}`, 'over', against]
  }
  const none: Shown = ['', null, '']
  const total = totalOf(row, people)
  const [paid, paidTally, paidTitle] = several
    ? tally(sum(row.paid), total, money, '每個人付的')
    : none
  const amounts = sum(row.amounts)
  const hasAmounts = Object.keys(row.amounts).length > 0
  const pct = (n: number) => `${Math.round(n * 100) / 100}%`
  const [part, partTally, partTitle] = exact
    ? !hasAmounts
      ? none
      : tally(amounts, row.total, money, '每個人的份')
    : percent
      ? tally(sum(row.weights), 100, pct, '比例')
      : none
  let fix: number | null = null
  let fixFrom: SplitFooterView['fixFrom'] = null
  if (row.total !== null) {
    if (exact && hasAmounts) {
      if (amounts > 0 && amounts !== row.total)
        [fix, fixFrom] = [amounts, 'parts']
    } else if (several) {
      const p = sum(row.paid)
      if (p > 0 && p !== row.total) [fix, fixFrom] = [p, 'paid']
    }
  }
  return {
    paid,
    paidTally,
    paidTitle,
    part,
    partTally,
    partTitle,
    fix,
    fixFrom,
  }
}

// ---------- paid back on the expense (ADR-158)

/**
 * A member line's cells for what was paid back: 已還 under 還欠, its account
 * under 帳戶, its date under 日期.
 */
export type RepaidField = 'repaid' | 'account' | 'date'

/**
 * Whether a line is a repayment shown on its expense's member line rather
 * than as a line of its own (ADR-160): it names an expense that is there
 * and not marked deleted.
 */
function onItsExpense(row: SplitRow, live: ReadonlySet<string>): boolean {
  return row.settlement && row.settles !== null && live.has(row.settles)
}

function liveExpenses(all: Array<SplitRow>): Set<string> {
  return new Set(
    all.filter((r) => !r.settlement && !r.deleted).map((r) => r.id),
  )
}

/** The lines of the page's grid: all of them but the repayments shown on their expense. */
export function shownLines(all: Array<SplitRow>): Array<SplitRow> {
  const live = liveExpenses(all)
  return all.filter((r) => !onItsExpense(r, live))
}

/**
 * The page's lines after a change to the shown ones (`next`): the
 * repayments shown on their expense kept, after them.
 */
export function withHidden(
  next: Array<SplitRow>,
  all: Array<SplitRow>,
): Array<SplitRow> {
  const live = liveExpenses(all)
  const ids = new Set(next.map((r) => r.id))
  return [
    ...next,
    ...all.filter((r) => onItsExpense(r, live) && !ids.has(r.id)),
  ]
}

/**
 * Whom `member` pays back on an expense: the one who paid it (with a
 * friend, the other one); a string says why they cannot.
 */
export function repaidTo(
  row: SplitRow,
  people: People,
  member: string,
): { to: string } | string {
  const friend = friendOf(people)
  const name = nameOf(people, member)
  if (row.settlement) return '還款沒有成員列'
  if (friend) {
    if (row.payer === member) return `${name}付了全部，是對方還${name}`
    return { to: member === people.me ? friend : people.me }
  }
  if (row.payer === null)
    return '幾個人一起付的分帳，誰還誰請用 :settle 或新增一筆還款'
  if (row.payer === member) return `${name}付的，是別人還${name}`
  return { to: row.payer }
}

/** The settlements typed as 已還 on the expense's line of `member`. */
export function repaymentsOf(
  rows: Array<SplitRow>,
  expenseId: string,
  member: string,
): Array<SplitRow> {
  return rows.filter(
    (r) =>
      !r.deleted &&
      r.settlement &&
      r.settles === expenseId &&
      r.payer === member,
  )
}

/** What `member` owes on the expense (their share less what they paid), 0 when nothing. */
export function owedOn(row: SplitRow, people: People, member: string): number {
  const n = effectsOf(row, people)?.get(member) ?? 0
  return n < 0 ? -n : 0
}

/** What a member still owes on an expense (ADR-159). */
export interface Owing {
  /** Their share less what they paid. */
  owed: number
  /** Paid back on the expense's line (已還). */
  repaid: number
  /** Still owed: what is left of `owed`, as far as their balance says they still owe. */
  left: number
}

/**
 * What each member still owes on each expense, by expense id and member
 * (ADR-159). A member's balance over the lines is what they still owe in
 * all; it is laid on their latest expenses first, each up to what is left
 * of it after what was paid back on its line, so a repayment that names no
 * expense (:settle) pays off the oldest. Lines marked deleted count for
 * nothing. The rows are in the page's order, newest first (ADR-161): of
 * two on one day, the one higher up is the later.
 */
export function owingOn(
  rows: Array<SplitRow>,
  people: People,
): Map<string, Map<string, Owing>> {
  const live = rows.filter((r) => !r.deleted)
  const balances = memberBalances(live, people)
  const out = new Map<string, Map<string, Owing>>()
  const latest = live
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !r.settlement)
    .toSorted((a, b) => b.r.date.localeCompare(a.r.date) || a.i - b.i)
  for (const [member, balance] of balances) {
    let due = Math.max(0, -balance)
    for (const { r } of latest) {
      const owed = owedOn(r, people, member)
      if (owed === 0) continue
      const repaid = repaymentsOf(live, r.id, member).reduce(
        (a, x) => a + (x.total ?? 0),
        0,
      )
      const left = Math.min(Math.max(0, owed - repaid), due)
      due -= left
      const of = out.get(r.id) ?? new Map<string, Owing>()
      of.set(member, { owed, repaid, left })
      out.set(r.id, of)
    }
  }
  return out
}

/** What a line's 還欠 cell shows. */
export interface OwingView {
  text: string
  /** Nothing left to pay: 已結清, 已還 300. */
  settled: boolean
  /** Who still owes what, for the tooltip. */
  title: string
}

/**
 * An expense's or a settlement's 還欠 cell: an expense says what is still
 * owed on it in all (已結清 once nothing is; empty when nobody owed
 * anything); a settlement's is empty, its amount says what it pays off.
 */
export function owingView(
  row: SplitRow,
  owing: Map<string, Map<string, Owing>>,
  people: People,
  minorUnits: number,
): OwingView {
  const money = (n: number) => formatAmount(n, minorUnits)
  if (row.deleted) return { text: '', settled: false, title: '' }
  // A settlement's amount already says what it pays off.
  if (row.settlement) return { text: '', settled: false, title: '' }
  const of = [...(owing.get(row.id) ?? new Map<string, Owing>())]
  if (of.length === 0) return { text: '', settled: false, title: '' }
  const left = of.reduce((a, [, o]) => a + o.left, 0)
  const who = of.filter(([, o]) => o.left > 0)
  return left === 0
    ? { text: '已結清', settled: true, title: '這一筆大家都還清了' }
    : {
        text: money(left),
        settled: false,
        title: who
          .map(([id, o]) => `${nameOf(people, id)}還欠 ${money(o.left)}`)
          .join('、'),
      }
}

/** What a member line shows of what they owe and paid back. */
export interface RepaidView {
  /** 欠 300 while they still owe, else 已還 300 or 已結清; empty when they owed nothing. */
  text: string
  settled: boolean
  /** The caller's account the money went into or out of, when it went through them. */
  account: string
  /** When they paid it back. */
  date: string
  /** The repayments' dates, for the tooltip. */
  title: string
}

export function repaidView(
  row: SplitRow,
  rows: Array<SplitRow>,
  people: People,
  member: string,
  owing: Owing | undefined,
  ctx: Context,
  now: Date = new Date(),
): RepaidView {
  const money = (n: number) => formatAmount(n, ctx.minorUnits)
  const paid = repaymentsOf(rows, row.id, member)
  const accounts = [
    ...new Set(
      paid.flatMap((r) =>
        needs(r, people).account && r.accountId
          ? [ctx.accounts.get(r.accountId)?.name ?? '']
          : [],
      ),
    ),
  ]
  const title = paid
    .map((r) => `${r.date} 還 ${money(r.total ?? 0)}`)
    .join('\n')
  const base = {
    account: accounts.join('、'),
    date: [...new Set(paid.map((r) => formatDate(r.date, now)))].join('、'),
    title,
  }
  if (!owing) return { ...base, text: '', settled: false }
  if (owing.left > 0)
    return { ...base, text: `欠 ${money(owing.left)}`, settled: false }
  return {
    ...base,
    text: owing.repaid > 0 ? `已還 ${money(owing.repaid)}` : '已結清',
    settled: true,
  }
}

/** Why a member line's 已還 or its account cannot be typed, or null. */
export function repaidLocked(
  row: SplitRow,
  rows: Array<SplitRow>,
  people: People,
  member: string,
  field: RepaidField,
): string | null {
  const to = repaidTo(row, people, member)
  if (typeof to === 'string') return to
  const paid = repaymentsOf(rows, row.id, member)
  if (paid.length > 1)
    return `${nameOf(people, member)}這一筆還了 ${paid.length} 次，請到那幾筆還款修改`
  if (field === 'date' && paid.length === 0)
    return '先在「還欠」欄填已還多少，再改日期'
  if (field === 'account') {
    if (paid.length === 0) return '先在「還欠」欄填已還多少，再選帳戶'
    if (!needs(paid[0], people).account) return '這筆還款沒有經過我，不用填帳戶'
  }
  return null
}

/**
 * The text a 已還 or account cell starts with: what was paid back on the
 * line, else what is still owed (`left`, owingOn).
 */
export function repaidText(
  row: SplitRow,
  rows: Array<SplitRow>,
  member: string,
  field: RepaidField,
  left: number,
  ctx: Context,
): string {
  const paid = repaymentsOf(rows, row.id, member).at(0)
  if (field === 'date') return paid?.date ?? ''
  if (field === 'account')
    return paid?.accountId ? (ctx.accounts.get(paid.accountId)?.name ?? '') : ''
  if (paid)
    return paid.total === null
      ? ''
      : amountInputValue(paid.total, ctx.minorUnits)
  return left > 0 ? amountInputValue(left, ctx.minorUnits) : ''
}

/** What typing in a 已還 or account cell does to the lines. */
export type RepaidChange =
  | { kind: 'none' }
  | { kind: 'add'; row: SplitRow }
  | { kind: 'update'; id: string; patch: Partial<SplitRow> }
  /** Removed when never saved, else marked deleted. */
  | { kind: 'remove'; id: string }

/**
 * What a 已還 or account cell's value does, or why it cannot: 已還 adds the
 * settlement (dated `fresh.date`, into or out of `fresh.accountId` when it
 * goes through the caller), changes its amount, or removes it when emptied
 * or 0; the account cell names the settlement's account.
 */
export function repaidPatch(
  row: SplitRow,
  rows: Array<SplitRow>,
  people: People,
  member: string,
  field: RepaidField,
  text: string,
  ctx: Context,
  fresh: { id: string; date: string; accountId: string | null },
): RepaidChange | string {
  const locked = repaidLocked(row, rows, people, member, field)
  if (locked) return locked
  const to = repaidTo(row, people, member)
  if (typeof to === 'string') return to
  const paid = repaymentsOf(rows, row.id, member).at(0)
  const value = text.trim()
  if (field === 'date') {
    if (!paid) return '先在「還欠」欄填已還多少，再改日期'
    const patch = splitPatch(
      'date',
      value,
      ctx,
      new Date(`${fresh.date}T00:00`),
    )
    if (typeof patch === 'string') return patch
    return patch.date === paid.date
      ? { kind: 'none' }
      : { kind: 'update', id: paid.id, patch }
  }
  if (field === 'account') {
    if (!paid) return '先在「還欠」欄填已還多少，再選帳戶'
    const account = [...ctx.accounts.values()].find(
      (a) => a.name === value && a.onBudget && !a.closed,
    )
    if (!account) return '要選預算內、沒有關閉的帳戶'
    return account.id === paid.accountId
      ? { kind: 'none' }
      : { kind: 'update', id: paid.id, patch: { accountId: account.id } }
  }
  const n = value === '' ? 0 : evalAmount(value, ctx.minorUnits)
  if (n === null || n < 0) return '還了多少？例如 300 或 120+80'
  if (n === 0) return paid ? { kind: 'remove', id: paid.id } : { kind: 'none' }
  if (paid)
    return n === paid.total
      ? { kind: 'none' }
      : { kind: 'update', id: paid.id, patch: { total: n } }
  const what = row.description.trim() || row.payee.trim()
  const settlement: SplitRow = {
    ...newSplitRow(fresh.id, fresh.date, null, null, people),
    description: [...(what ? `還款：${what}` : '還款')].slice(0, 200).join(''),
    total: n,
    settlement: true,
    payer: member,
    receiver: friendOf(people) ? null : to.to,
    method: 'exact',
    settles: row.id,
  }
  if (needs(settlement, people).account) {
    // Paid back to the caller: into the account they paid from.
    const own = to.to === people.me ? row.accountId : null
    settlement.accountId = own ?? fresh.accountId
  }
  return { kind: 'add', row: settlement }
}

// ---------- several member lines at once (ADR-161)

/** A line of the grid: an expense's own (`sub` -1) or one of its member lines. */
export interface LinePlace {
  row: number
  sub: number
}

/**
 * The member lines from one place of the grid to another, both included,
 * in the grid's order: those of the open expenses (`open`, by row),
 * `members` under each. Expense lines and 合計 lines are not among them.
 */
export function memberLinesBetween(
  a: LinePlace,
  b: LinePlace,
  members: number,
  open: (row: number) => boolean,
): Array<LinePlace> {
  const upTo = (x: LinePlace, y: LinePlace) =>
    x.row < y.row || (x.row === y.row && x.sub <= y.sub)
  const [lo, hi] = upTo(a, b) ? [a, b] : [b, a]
  const out: Array<LinePlace> = []
  for (let row = lo.row; row <= hi.row; row++) {
    if (!open(row)) continue
    for (let sub = 0; sub < members; sub++) {
      const at = { row, sub }
      if (upTo(lo, at) && upTo(at, hi)) out.push(at)
    }
  }
  return out
}

/** What a value typed for several member lines at once does. */
export interface MemberLinesChange {
  rows: Array<SplitRow>
  /** The lines changed, added or removed, by id. */
  changed: Array<string>
  /** Member lines left as they were: they cannot take the value. */
  skipped: number
  /** Why the first of those cannot. */
  error: string
}

/**
 * A value typed for several member lines at once (ADR-161), as typing it
 * on each in turn would do: their part or what they paid
 * (splitLinePatch; 分 or 不分 for a member in or out of 平分), or what
 * they paid back, its account or its date (repaidPatch, a new repayment
 * from `fresh`). A line that cannot take it is passed over and the first
 * reason kept. Paying back may be recorded also on an expense the caller
 * may not change (ADR-158), not on a repayment they may not change.
 */
export function patchMemberLines(
  all: Array<SplitRow>,
  lines: Array<{ id: string; member: string }>,
  field: SplitLineField | RepaidField,
  text: string,
  people: People,
  ctx: Context,
  fresh: () => { id: string; date: string; accountId: string | null },
): MemberLinesChange {
  let rows = all
  const changed = new Set<string>()
  let skipped = 0
  let error = ''
  const skip = (why: string) => {
    skipped++
    error ||= why
  }
  for (const { id, member } of lines) {
    const row = rows.find((r) => r.id === id)
    if (!row) continue
    if (row.deleted) {
      skip('這筆分帳已標記刪除')
      continue
    }
    if (field === 'repaid' || field === 'account' || field === 'date') {
      const paid = repaymentsOf(rows, id, member).at(0)
      const locked = paid ? lineLocked(paid, people) : null
      if (locked) {
        skip(locked)
        continue
      }
      const result = repaidPatch(
        row,
        rows,
        people,
        member,
        field,
        text,
        ctx,
        fresh(),
      )
      if (typeof result === 'string') {
        skip(result)
        continue
      }
      switch (result.kind) {
        case 'none':
          break
        case 'add':
          rows = [...rows, result.row]
          changed.add(result.row.id)
          break
        case 'update':
          rows = rows.map((r) =>
            r.id === result.id ? { ...r, ...result.patch } : r,
          )
          changed.add(result.id)
          break
        case 'remove':
          rows = rows.flatMap((r) =>
            r.id !== result.id ? [r] : r.base ? [{ ...r, deleted: true }] : [],
          )
          changed.add(result.id)
          break
      }
      continue
    }
    const locked = lineLocked(row, people)
    if (locked) {
      skip(locked)
      continue
    }
    let patch: Partial<SplitRow> | string
    if (splitLineToggles(row, field)) {
      // A switch: 分 puts them in the split, 不分 takes them out.
      const want = text.trim()
      if (want !== '分' && want !== '不分') {
        skip('平分的成員列輸入「分」或「不分」')
        continue
      }
      if (row.among.includes(member) === (want === '分')) continue
      patch = splitLinePatch(row, people, member, field, '', ctx.minorUnits)
    } else
      patch = splitLinePatch(row, people, member, field, text, ctx.minorUnits)
    if (typeof patch === 'string') {
      skip(patch)
      continue
    }
    const next = { ...row, ...patch }
    if (JSON.stringify(next) === JSON.stringify(row)) continue
    rows = rows.map((r) => (r.id === id ? next : r))
    changed.add(id)
  }
  return { rows, changed: [...changed], skipped, error }
}

// ---------- spreadsheet cells (ADR-155)

/** The columns typed in an expense, in the grid's order (copied and pasted). */
export const typedSplitColumns: Array<SplitColumn> = splitColumns.filter(
  (c) => !derivedSplitColumns.has(c),
)

/**
 * The order pasted cells are applied in: the total, then who paid and how
 * it is divided (which say whether a category and an account are needed),
 * the rest after.
 */
const pasteOrder: Array<SplitColumn> = [
  'amount',
  'split',
  'date',
  'payee',
  'description',
  'note',
  'category',
  'account',
]

/**
 * Expenses as spreadsheet cells (ADR-155): a header row of the typed
 * columns, then each expense as the grid shows it, amounts as typed, so
 * they paste into Excel and back. What is derived (我的份, 還欠) is left out,
 * and so are a category or an account the expense does not need.
 */
export function splitCells(
  rows: Array<SplitRow>,
  people: People,
  ctx: Context,
): Array<Array<string>> {
  return [
    typedSplitColumns.map((c) => splitLabels[c]),
    ...rows.map((row) => {
      const need = needs(row, people)
      return typedSplitColumns.map((c) => {
        switch (c) {
          case 'split':
            return choiceText(row, people)
          case 'amount': {
            // A group's 指定金額 with no total: its parts' sum, as shown.
            const total = row.total ?? totalOf(row, people)
            return total === null ? '' : amountInputValue(total, ctx.minorUnits)
          }
          case 'category':
            return need.category ? splitCellText(row, c, ctx) : ''
          case 'account':
            return need.account ? splitCellText(row, c, ctx) : ''
          default:
            return splitCellText(row, c, ctx)
        }
      })
    }),
  ]
}

/**
 * Spreadsheet lines as new expenses (ADR-155): columns by a header row of
 * the grid's labels, else the typed columns in order; each value read as
 * typing it in its cell would be (the 誰付・怎麼分 cell from its list), the
 * derived columns, and a category or an account the expense does not need,
 * passed over. A line with a value that cannot be read is left out and
 * named in `problems` (1-based, counting the lines pasted).
 */
export function splitsFromCells(
  lines: Array<Array<string>>,
  people: People,
  ctx: Context,
  today: Date,
  fresh: () => SplitRow,
): {
  rows: Array<SplitRow>
  problems: Array<{ line: number; message: string }>
} {
  const labels = new Map(splitColumns.map((c) => [splitLabels[c], c] as const))
  const head = lines[0] ?? []
  const named = head.length > 0 && head.every((t) => labels.has(t.trim()))
  const columns: Array<SplitColumn | undefined> = named
    ? head.map((t) => labels.get(t.trim()))
    : typedSplitColumns
  const rows: Array<SplitRow> = []
  const problems: Array<{ line: number; message: string }> = []
  ;(named ? lines.slice(1) : lines).forEach((cells, i) => {
    let row = fresh()
    const values = new Map<SplitColumn, string>()
    cells.forEach((text, k) => {
      const c = columns[k]
      if (c && !derivedSplitColumns.has(c) && text.trim() !== '')
        values.set(c, text)
    })
    for (const c of pasteOrder) {
      const text = values.get(c)
      if (text === undefined) continue
      const need = needs(row, people)
      if (
        (c === 'category' && !need.category) ||
        (c === 'account' && !need.account)
      )
        continue
      const patch =
        c === 'split'
          ? choicePatch(row, people, text)
          : splitPatch(c, text, ctx, today)
      if (typeof patch === 'string') {
        problems.push({ line: i + 1, message: `${splitLabels[c]}：${patch}` })
        return
      }
      row = { ...row, ...patch }
    }
    rows.push(row)
  })
  return { rows, problems }
}
