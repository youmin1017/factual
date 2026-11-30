import { formatAmount } from './money.ts'
import { evalAmount } from './register.ts'
import { nameOf, paidBy, receiverOf, sharesOf } from './split.ts'
import type { People, SplitMethod, SplitRow } from './split.ts'

// How a shared expense is split, as lines under its line (ADR-110, ADR-142)
// rather than a form under its cell: one line per member, with what they
// paid (under 誰付) and their part (under 分法: in or out, an amount, a
// percentage or a number of shares, as the method says), and what their
// share comes to (under 我的份). The line's own 誰付 and 分法 cells pick
// the payer (or 多人付) and the method (平分, 指定金額, 比例, 份數, or
// 還款, which replaces the old 類型). A cell is written into the line as
// typed; whether the parts add up is checked at :w (validateSplit), as any
// other problem. Pure, tested with node.

/** A member line's editable cells. */
export type SplitLineField = 'paid' | 'part'

/** What a member line shows. */
export interface SplitLineView {
  member: string
  name: string
  paid: string
  part: string
  share: string
  /** What an empty cell says, muted: what to type there. */
  paidHint: string
  partHint: string
  /** The part is worked out (a friend's: the rest), not typed. */
  partDerived: boolean
}

export const methodLabels: Record<SplitMethod | 'settlement', string> = {
  equal: '平分',
  exact: '指定金額',
  percent: '比例',
  shares: '份數',
  settlement: '還款',
}

/** Several people paid (the 誰付 option). */
export const SEVERAL_LABEL = '多人付'

function friendOf(people: People): string | null {
  return people.friend
}

/** The members a line lists, in member order. */
export function lineMembers(people: People): Array<string> {
  return people.members.map((m) => m.id)
}

/** Whether the member's part is in the split (equal) or receives (a settlement). */
function partOf(
  row: SplitRow,
  people: People,
  id: string,
  minorUnits: number,
): string {
  if (row.settlement) {
    return receiverOf(row, people) === id ? '收款' : ''
  }
  switch (row.method) {
    case 'equal':
      return row.among.includes(id) ? '分' : '不分'
    case 'exact': {
      const friend = friendOf(people)
      if (friend && id === friend) return ''
      return id in row.amounts ? formatAmount(row.amounts[id], minorUnits) : ''
    }
    case 'percent': {
      const friend = friendOf(people)
      if (friend && id === friend) return ''
      return id in row.weights ? `${row.weights[id]}%` : ''
    }
    case 'shares':
      return id in row.weights ? String(row.weights[id]) : ''
  }
}

/** The member lines of an expense line. */
export function splitLines(
  row: SplitRow,
  people: People,
  minorUnits: number,
): Array<SplitLineView> {
  const paid = paidBy(row, people)
  const shares = sharesOf(row, people)
  const friend = friendOf(people)
  return lineMembers(people).map((id) => {
    let part = partOf(row, people, id, minorUnits)
    // A friend's part is the rest of the caller's.
    const derived =
      friend === id &&
      !row.settlement &&
      (row.method === 'exact' || row.method === 'percent')
    if (derived) {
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
      paid: paid?.get(id) ? formatAmount(paid.get(id) ?? 0, minorUnits) : '',
      part,
      share: shares?.has(id)
        ? formatAmount(shares.get(id) ?? 0, minorUnits)
        : '',
      paidHint: row.settlement ? '' : '付了',
      partHint: row.settlement
        ? ''
        : { equal: '', exact: '金額', percent: '%', shares: '份數' }[
            row.method
          ],
      partDerived: derived,
    }
  })
}

/** Why a member line's cell cannot change, or null. */
export function splitLineLocked(
  row: SplitRow,
  people: People,
  member: string,
  field: SplitLineField,
): string | null {
  const friend = friendOf(people)
  if (field === 'paid') {
    if (row.settlement) return '還款由一個人付：在這一筆的「誰付」選'
    if (friend && member === friend && row.payer === null)
      return `${nameOf(people, friend)}付的是總額減掉我付的`
    return null
  }
  if (row.settlement) return friend ? '還款給另一個人' : null
  if (friend && member === friend) {
    if (row.method === 'equal') return '兩個人平分'
    if (row.method === 'exact')
      return `${nameOf(people, friend)}的份是總額減掉我的份`
    if (row.method === 'percent')
      return `${nameOf(people, friend)}的比例是 100% 減掉我的`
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
  if (field === 'paid') return row.payer === null ? view.paid : ''
  return view.part.replace(/%$/, '')
}

/**
 * Whether a cell is switched rather than typed: a member in or out of an
 * equal split, or the receiver of a settlement.
 */
export function splitLineToggles(
  row: SplitRow,
  field: SplitLineField,
): boolean {
  return field === 'part' && (row.settlement || row.method === 'equal')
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
  if (field === 'paid') {
    const paid = { ...(row.payer === null ? row.paid : {}) }
    if (value === '') delete paid[member]
    else {
      const n = evalAmount(value, minorUnits)
      if (n === null || n < 0) return '付了多少？例如 300 或 120+80'
      paid[member] = n
    }
    // One who paid it all is the payer.
    const ids = Object.keys(paid).filter((id) => paid[id] > 0)
    if (ids.length === 1 && row.total !== null && paid[ids[0]] === row.total)
      return { payer: ids[0], paid: {} }
    return { payer: null, paid }
  }
  if (row.settlement) return { receiver: member }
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

/** The 誰付 cell's choices: the members, and 多人付 (not for a settlement). */
export function payerOptions(row: SplitRow, people: People): Array<string> {
  const names = people.members.map((m) => nameOf(people, m.id))
  return row.settlement ? names : [...names, SEVERAL_LABEL]
}

/** What picking in the 誰付 cell does, or why it cannot. */
export function payerPatch(
  row: SplitRow,
  people: People,
  text: string,
): Partial<SplitRow> | string {
  const value = text.trim()
  if (value === SEVERAL_LABEL) {
    if (row.settlement) return '還款只有一個人付'
    return { payer: null, paid: {} }
  }
  const m = people.members.find((x) => nameOf(people, x.id) === value)
  if (!m) return '請從清單選誰付'
  const patch: Partial<SplitRow> = { payer: m.id, paid: {} }
  // A settlement's receiver is never its payer.
  if (row.settlement && row.receiver === m.id) patch.receiver = null
  return patch
}

/** The 分法 cell's choices. */
export function methodOptions(): Array<string> {
  return Object.values(methodLabels)
}

/** The 分法 cell's text. */
export function methodText(row: SplitRow): string {
  return row.settlement ? methodLabels.settlement : methodLabels[row.method]
}

/** What picking in the 分法 cell does: a method (parts start over), or a settlement. */
export function methodPatch(
  row: SplitRow,
  people: People,
  text: string,
): Partial<SplitRow> | string {
  const value = text.trim()
  const key = (
    Object.keys(methodLabels) as Array<SplitMethod | 'settlement'>
  ).find((k) => methodLabels[k] === value)
  if (!key) return '請從清單選：平分、指定金額、比例、份數或還款'
  const everyone = lineMembers(people)
  if (key === 'settlement') {
    const payer = row.payer ?? people.me
    return {
      settlement: true,
      payer,
      paid: {},
      method: 'exact',
      receiver: friendOf(people)
        ? null
        : (everyone.find((id) => id !== payer) ?? null),
      among: everyone,
      amounts: {},
      weights: {},
    }
  }
  if (!row.settlement && row.method === key) return {}
  // With a friend the caller's part starts at half (the friend's is the rest).
  const friend = friendOf(people)
  const half = row.total === null ? null : Math.floor(row.total / 2)
  return {
    settlement: false,
    receiver: null,
    method: key,
    among: everyone,
    amounts:
      friend && key === 'exact' && half !== null ? { [people.me]: half } : {},
    weights:
      key === 'shares'
        ? Object.fromEntries(everyone.map((id) => [id, 1]))
        : friend && key === 'percent'
          ? { [people.me]: 50 }
          : {},
  }
}

/** Whether the lines under an expense need filling in for it to be saved. */
export function needsLines(row: SplitRow): boolean {
  return (
    !row.settlement &&
    (row.payer === null || row.method === 'exact' || row.method === 'percent')
  )
}
