// The 收付款對象 page (ADR-069, ADR-215, ADR-225): every payee of the
// budget as a line of a grid, renamed in its 名稱, merged into another by
// naming it in 合併到, deleted with dd when nothing uses it; the companies
// learned for it from invoices are lines under it (za), forgotten with dd.
// `:w` sends the buffer through `POST …/payees/batch`. Pure, tested with
// node.

import { companyShort } from './invoices.ts'
import type { Schemas } from './api'
import type { PayeeFacts } from './query.ts'

type Payee = Schemas['Payee']
type PayeeSeller = Schemas['PayeeSeller']
export type PayeeKind = Schemas['PayeeKind']
export type PayeeBatch = Schemas['PayeeBatch']

export type PayeeColumn =
  | 'name'
  | 'kind'
  | 'merge'
  | 'sellers'
  | 'category'
  | 'count'

export const payeeColumns: Array<PayeeColumn> = [
  'name',
  'kind',
  'sellers',
  'category',
  'merge',
  'count',
]

export const payeeLabels: Record<PayeeColumn, string> = {
  name: '名稱',
  kind: '類型',
  merge: '合併到',
  sellers: '發票公司',
  category: '上次分類',
  count: '交易',
}

/** The longest name a payee may have (as the server's). */
export const MAX_PAYEE_NAME = 64

export interface PayeeLine {
  id: string
  /** The payee as saved. */
  base: Payee
  /** Its name as typed. */
  name: string
  /** What it is, as the user says (ADR-228); null leaves it to the guess. */
  kind: PayeeKind | null
  /** The payee it is merged into on :w; null for none. */
  mergeInto: string | null
  /** `dd`: deleted on :w. */
  deleted: boolean
  /** Tax IDs of the companies forgotten on :w (`dd` on a company's line). */
  forgotten: Array<string>
}

export type PayeeStatus = 'clean' | 'changed' | 'deleted'

export function payeeLines(payees: Array<Payee>): Array<PayeeLine> {
  return payees.map((p) => ({
    id: p.id,
    base: p,
    name: p.name,
    kind: p.kind,
    mergeInto: null,
    deleted: false,
    forgotten: [],
  }))
}

export function payeeStatus(line: PayeeLine): PayeeStatus {
  if (line.deleted) return 'deleted'
  return line.name !== line.base.name ||
    line.kind !== line.base.kind ||
    line.mergeInto !== null ||
    line.forgotten.length > 0
    ? 'changed'
    : 'clean'
}

export function isPayeeChanged(line: PayeeLine): boolean {
  return payeeStatus(line) !== 'clean'
}

/** Whether the line stays a payee after :w (neither merged nor deleted). */
export function stays(line: PayeeLine): boolean {
  return !line.deleted && line.mergeInto === null
}

/** A line of the grid: a payee, or one of its companies under it. */
export type PayeeRow =
  | { kind: 'payee'; line: PayeeLine; open: boolean }
  | { kind: 'seller'; line: PayeeLine; seller: PayeeSeller; last: boolean }

/** The grid's lines: the payees kept by `keep`, the open ones' companies under them. */
export function payeeRows(
  lines: Array<PayeeLine>,
  open: ReadonlySet<string>,
  keep: (line: PayeeLine) => boolean = () => true,
): Array<PayeeRow> {
  const out: Array<PayeeRow> = []
  for (const line of lines) {
    if (!keep(line)) continue
    const opened = open.has(line.id) && line.base.sellers.length > 0
    out.push({ kind: 'payee', line, open: opened })
    if (!opened) continue
    line.base.sellers.forEach((seller, i) =>
      out.push({
        kind: 'seller',
        line,
        seller,
        last: i === line.base.sellers.length - 1,
      }),
    )
  }
  return out
}

/** What the filter reads of a line: its name as typed. */
export function payeeFacts(line: PayeeLine): PayeeFacts {
  return {
    name: line.name,
    sellers: line.base.sellers,
    lastCategoryId: line.base.lastCategoryId,
  }
}

export function payeeCellText(
  line: PayeeLine,
  col: PayeeColumn,
  lines: Array<PayeeLine>,
  categories: Map<string, { path: string }>,
): string {
  switch (col) {
    case 'name':
      return line.name
    case 'kind': {
      const kind = line.kind ?? line.base.kindGuess
      return kind ? kindLabels[kind] : ''
    }
    case 'merge':
      return line.mergeInto
        ? (lines.find((l) => l.id === line.mergeInto)?.name ?? '')
        : ''
    case 'sellers':
      return line.base.sellers.map((s) => companyShort(s.name)).join('、')
    case 'category':
      return line.base.lastCategoryId
        ? (categories.get(line.base.lastCategoryId)?.path ?? '')
        : ''
    case 'count':
      return String(line.base.transactionCount)
  }
}

/** The 名稱 typed: the line renamed, or why it cannot be. */
export function renamePayee(
  lines: Array<PayeeLine>,
  id: string,
  text: string,
): Array<PayeeLine> | string {
  const line = lines.find((l) => l.id === id)
  if (!line) return '找不到這個收付款對象'
  const name = text.trim()
  if (name === line.name) return lines
  if (name === '') return '名稱不能空白；要刪除用 dd'
  if ([...name].length > MAX_PAYEE_NAME)
    return `名稱最多 ${MAX_PAYEE_NAME} 個字`
  if (line.mergeInto !== null)
    return '這個對象要合併掉了，不用改名（先清空「合併到」）'
  const taken = lines.find((l) => l.id !== id && stays(l) && l.name === name)
  if (taken) return `已經有「${name}」：要合併的話在「合併到」填它`
  return lines.map((l) => (l.id === id ? { ...l, name } : l))
}

/** How a kind reads in the 類型 cell. */
export const kindLabels: Record<PayeeKind, string> = {
  person: '人',
  business: '公司',
}

/** What the 類型 cell offers: the kinds, and the guess. */
export const kindChoices: Array<{ text: string; hint: string }> = [
  { text: '人', hint: '分帳的朋友、群組成員' },
  { text: '公司', hint: '店家、公司、機關' },
  { text: '自動', hint: '照自動判斷' },
]

/** Whether the 類型 cell shows the guess rather than what the user said. */
export function kindGuessed(line: PayeeLine): boolean {
  return line.kind === null && line.base.kindGuess !== null
}

/** The 類型 typed for the lines `ids`: 人, 公司, or 自動 (or nothing) for the guess. */
export function setKind(
  lines: Array<PayeeLine>,
  ids: Array<string>,
  text: string,
): Array<PayeeLine> | string {
  const t = text.trim()
  const kind: PayeeKind | null | undefined =
    t === '' || t === '自動'
      ? null
      : (Object.keys(kindLabels) as Array<PayeeKind>).find(
          (k) => kindLabels[k] === t,
        )
  if (kind === undefined)
    return '類型是「人」或「公司」，清空或「自動」照自動判斷'
  const set = new Set(ids)
  return lines.map((l) =>
    set.has(l.id) && l.kind !== kind ? { ...l, kind } : l,
  )
}

/** The payee a 合併到 names: a line that stays, by its name as typed. */
export function mergeTarget(
  lines: Array<PayeeLine>,
  text: string,
): PayeeLine | string {
  const name = text.trim()
  const found = lines.find((l) => l.name === name)
  if (!found) return `沒有「${name}」這個收付款對象`
  if (found.deleted) return `「${name}」標記要刪除了`
  if (found.mergeInto !== null) {
    const next = lines.find((l) => l.id === found.mergeInto)
    return `「${name}」要合併到「${next?.name ?? ''}」，選留下來的那個`
  }
  return found
}

/**
 * The lines `ids` merged into `targetId` (null: not merged). What was
 * merged into one of them goes to the target too, so nothing is merged
 * into a payee that goes away; the target itself is left as it is.
 */
export function mergeInto(
  lines: Array<PayeeLine>,
  ids: Array<string>,
  targetId: string | null,
): Array<PayeeLine> | string {
  const set = new Set(ids.filter((id) => id !== targetId))
  if (set.size === 0) return '不能合併到自己'
  if (targetId !== null) {
    const target = lines.find((l) => l.id === targetId)
    if (!target) return '找不到要合併到的收付款對象'
    if (!stays(target)) return `「${target.name}」不會留下來，選留下來的那個`
  }
  return lines.map((l) => {
    if (set.has(l.id))
      return {
        ...l,
        mergeInto: targetId,
        deleted: false,
        // A payee merged away keeps no name or kind of its own.
        name: targetId === null ? l.name : l.base.name,
        kind: targetId === null ? l.kind : l.base.kind,
      }
    if (targetId !== null && l.mergeInto !== null && set.has(l.mergeInto))
      return { ...l, mergeInto: targetId }
    return l
  })
}

/**
 * `:merge` without a name: the payee kept is the most used of `ids` (the
 * first of them when they are used alike); the others are merged into it.
 */
export function keptOf(
  lines: Array<PayeeLine>,
  ids: Array<string>,
): PayeeLine | null {
  const set = new Set(ids)
  let best: PayeeLine | null = null
  for (const l of lines) {
    if (!set.has(l.id) || !stays(l)) continue
    if (!best || l.base.transactionCount > best.base.transactionCount) best = l
  }
  return best
}

/**
 * `dd` on payees: each marked deleted, or back when it already was. A
 * payee in use, or one others are merged into, cannot be deleted: why is
 * `reason`.
 */
export function toggleDeleted(
  lines: Array<PayeeLine>,
  ids: Array<string>,
): { lines: Array<PayeeLine>; changed: number; reason: string } {
  const set = new Set(ids)
  let reason = ''
  let changed = 0
  const next = lines.map((l) => {
    if (!set.has(l.id)) return l
    if (l.deleted) {
      changed++
      return { ...l, deleted: false }
    }
    if (l.base.transactionCount > 0) {
      reason ||= `「${l.base.name}」還有 ${l.base.transactionCount} 筆交易：要併到別的名稱，在「合併到」填它（或 :merge）`
      return l
    }
    const into = lines.filter((o) => o.mergeInto === l.id)
    if (into.length > 0) {
      reason ||= `「${into[0].name}」要合併到「${l.name}」，不能刪除它`
      return l
    }
    changed++
    return {
      ...l,
      deleted: true,
      mergeInto: null,
      name: l.base.name,
      kind: l.base.kind,
    }
  })
  return { lines: next, changed, reason }
}

/** `dd` on a company's line: forgotten on :w, or remembered again. */
export function toggleForgotten(
  lines: Array<PayeeLine>,
  id: string,
  taxIds: Array<string>,
): Array<PayeeLine> {
  return lines.map((l) => {
    if (l.id !== id) return l
    const now = new Set(l.forgotten)
    const all = taxIds.every((t) => now.has(t))
    for (const t of taxIds) {
      if (all) now.delete(t)
      else now.add(t)
    }
    return {
      ...l,
      forgotten: l.base.sellers.map((s) => s.taxId).filter((t) => now.has(t)),
    }
  })
}

/** What `:w` sends: every line changed. */
export function payeeBatch(lines: Array<PayeeLine>): PayeeBatch {
  const batch: PayeeBatch = { changes: [], deletes: [] }
  for (const l of lines) {
    if (l.deleted) {
      batch.deletes.push(l.id)
      continue
    }
    if (!isPayeeChanged(l)) continue
    batch.changes.push({
      id: l.id,
      ...(l.mergeInto !== null
        ? { mergeInto: l.mergeInto }
        : l.name !== l.base.name
          ? { name: l.name }
          : {}),
      ...(l.mergeInto === null && l.kind !== l.base.kind
        ? { kind: l.kind ?? 'auto' }
        : {}),
      ...(l.forgotten.length > 0 ? { forget: l.forgotten } : {}),
    })
  }
  return batch
}

/** After a save, or a draft read: lines still changed laid over what is saved now. */
export function mergeSavedPayees(
  saved: Array<Payee>,
  left: Array<PayeeLine>,
): Array<PayeeLine> {
  const waiting = new Map(left.map((l) => [l.id, l]))
  const known = new Set(saved.map((p) => p.id))
  return payeeLines(saved).map((fresh) => {
    const l = waiting.get(fresh.id)
    if (!l) return fresh
    const taxIds = new Set(fresh.base.sellers.map((s) => s.taxId))
    return {
      ...l,
      base: fresh.base,
      mergeInto: l.mergeInto && known.has(l.mergeInto) ? l.mergeInto : null,
      deleted: l.deleted && fresh.base.transactionCount === 0,
      forgotten: l.forgotten.filter((t) => taxIds.has(t)),
    }
  })
}

/** The problems of a batch, by the server's codes. */
export const payeeProblemMessages: Record<string, string> = {
  not_found: '找不到這個收付款對象（可能已被刪除或合併）',
  duplicate_id: '這一列重複出現',
  invalid_payee_name: `名稱是 1 到 ${MAX_PAYEE_NAME} 個字`,
  payee_exists: '已經有同名的收付款對象：要合併的話在「合併到」填它',
  payee_in_use: '還有交易或排程用到它：在「合併到」填另一個名稱',
  invalid_merge: '不能合併到自己',
  merge_target_gone: '要合併到的對象也被合併或刪除了，換一個留下來的',
  invalid_payee_kind: '類型是「人」或「公司」，或照自動判斷',
}

/** What the line will do on :w, in a sentence (its marker's hover). */
export function payeeHint(line: PayeeLine, lines: Array<PayeeLine>): string {
  if (line.deleted) return ':w 後刪除'
  const parts: Array<string> = []
  if (line.mergeInto) {
    const to = lines.find((l) => l.id === line.mergeInto)?.name ?? ''
    parts.push(`:w 後併入「${to}」：交易、排程和發票公司都移過去`)
  } else {
    if (line.name !== line.base.name) parts.push(`原名「${line.base.name}」`)
    if (line.kind !== line.base.kind)
      parts.push(
        line.kind ? `標成${kindLabels[line.kind]}` : '類型改回自動判斷',
      )
  }
  if (line.forgotten.length > 0)
    parts.push(`${line.forgotten.length} 家公司的發票不再猜這個名稱`)
  return parts.join('；')
}
