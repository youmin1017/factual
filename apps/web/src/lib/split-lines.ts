import { formatAmount } from './money.ts'
import { evalAmount } from './register.ts'
import { nameOf, paidBy, receiverOf, sharesOf } from './split.ts'
import type { People, SplitMethod, SplitRow } from './split.ts'

// How a shared expense is split (ADR-142, ADR-144). One cell says who paid
// and how it is divided, picked from a list: 我付・平分, 小明付・全算我,
// 我付・指定金額, 小明還我... With a friend there is no 多人付, and 全算
// (the other one bears all of it) is a choice of its own, kept as 100% and
// 0% so that it stays right when the total changes. Where the parts are
// typed (指定金額, 比例, 份數, a group's members in or out of 平分, what
// each paid when several did), they are lines under the expense's line
// (ADR-110), one per member, each with one cell to type in: the part under
// 誰付・怎麼分, and what they paid under 金額 only when several paid.
// Whether the parts add up is checked at :w (validateSplit), as any other
// problem. Pure, tested with node.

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
  /** The part is worked out (a friend's: the rest), not typed. */
  partDerived: boolean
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
  const ways: Array<Way> = friend
    ? ['equal', 'all', 'exact', 'percent', 'shares']
    : ['equal', 'exact', 'percent', 'shares']
  // With a friend: 我付・平分, 我付・全算小明, then the friend's, then the rest.
  const payers: Array<string | null> = [...everyone]
  // 多人付 only in a group, or on a line that already has it.
  if (!friend || (row.payer === null && !row.settlement)) payers.push(null)
  const first: Array<Way> = friend ? ['equal', 'all'] : ways
  for (const payer of payers)
    for (const way of first)
      if (!(way === 'all' && payer === null))
        out.push([
          `${payerWord(people, payer)}${DOT}${wayText(people, payer, way)}`,
          () => expensePatch(row, people, payer, way),
        ])
  if (friend)
    for (const payer of payers)
      for (const way of ['exact', 'percent', 'shares'] as const)
        out.push([
          `${payerWord(people, payer)}${DOT}${methodLabels[way]}`,
          () => expensePatch(row, people, payer, way),
        ])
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
  const found = choices(row, people).find(([t]) => key(t) === value)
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

/** Whether an expense has member lines to show under it. */
export function hasLines(row: SplitRow, people: People): boolean {
  if (row.settlement || bearsAll(row, people)) return false
  if (row.payer === null) return true
  return !friendOf(people) || row.method !== 'equal'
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

/** The member lines of an expense line. */
export function splitLines(
  row: SplitRow,
  people: People,
  minorUnits: number,
): Array<SplitLineView> {
  const paid = paidBy(row, people)
  const shares = sharesOf(row, people)
  const friend = friendOf(people)
  const several = row.payer === null
  return lineMembers(people).map((id) => {
    let part = partOf(row, people, id, minorUnits)
    // A friend's part is the rest of the caller's.
    const derived =
      friend === id && (row.method === 'exact' || row.method === 'percent')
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
      paid:
        several && paid?.get(id)
          ? formatAmount(paid.get(id) ?? 0, minorUnits)
          : '',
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
    if (row.payer !== null)
      return `${payerWord(people, row.payer)}全部：要改在這一筆的「誰付・怎麼分」選`
    if (friend && member === friend)
      return `${nameOf(people, friend)}付的是總額減掉我付的`
    return null
  }
  if (friend && member === friend) {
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
  if (field === 'paid') {
    const paid = { ...row.paid }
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
