// The 載具 view of the 發票 page (ADR-216): the caller's carriers, each
// with the account it pays from in this budget (a card, an 悠遊卡's
// account), how many invoices it has and its latest. A line is a carrier
// and the account wanted for it; `:w` sends those wanted otherwise than
// saved through the invoices batch (`carriers`). Carriers are known by
// their id, so one renamed in 發票存摺 keeps its account. Pure, tested
// with node.

import { carrierAccount, carrierKindText, shortDate } from './invoices.ts'
import type { InvoiceBatch, InvoiceCarrier } from './invoices.ts'
import type { Context } from './register.ts'

export type CarrierColumn = 'kind' | 'name' | 'account' | 'invoices' | 'last'

export const carrierColumns: Array<CarrierColumn> = [
  'kind',
  'name',
  'account',
  'invoices',
  'last',
]

export const carrierLabels: Record<CarrierColumn, string> = {
  kind: '類型',
  name: '名稱',
  account: '付款帳戶',
  invoices: '張數',
  last: '最近',
}

export interface CarrierLine {
  id: string
  base: InvoiceCarrier
  /** The account it pays from here, as wanted; null when it is no means of payment. */
  accountId: string | null
}

export function carrierLines(
  carriers: Array<InvoiceCarrier>,
): Array<CarrierLine> {
  return carriers.map((c) => ({ id: c.id, base: c, accountId: c.accountId }))
}

export function isCarrierChanged(line: CarrierLine): boolean {
  return line.accountId !== line.base.accountId
}

export function carrierCellText(
  line: CarrierLine,
  col: CarrierColumn,
  ctx: Pick<Context, 'accounts'>,
): string {
  const c = line.base
  switch (col) {
    case 'kind':
      return carrierKindText(c.type)
    case 'name':
      return c.name
    case 'account':
      return line.accountId
        ? (ctx.accounts.get(line.accountId)?.name ?? '')
        : ''
    case 'invoices':
      return String(c.invoices)
    case 'last':
      return c.lastDate
        ? `${c.lastDate.slice(0, 4)}/${shortDate(c.lastDate)}`
        : ''
  }
}

/** The 付款帳戶 typed: an account by name, or none when empty. */
export function patchCarrierAccount(
  line: CarrierLine,
  text: string,
  ctx: Pick<Context, 'accounts'>,
): CarrierLine | string {
  const found = carrierAccount(text, ctx)
  if (typeof found === 'string') return found
  return { ...line, accountId: found.accountId }
}

/** `dd`: the carrier pays from no account (it is no means of payment). */
export function clearCarrierAccount(line: CarrierLine): CarrierLine | string {
  if (line.accountId === null) return '這個載具沒有付款帳戶'
  return { ...line, accountId: null }
}

/** What `:w` sends: the carriers wanted otherwise than saved. */
export function carrierBatch(lines: Array<CarrierLine>): InvoiceBatch {
  return {
    actions: [],
    carriers: lines
      .filter(isCarrierChanged)
      .map((l) => ({ carrierId: l.id, accountId: l.accountId })),
  }
}

/** After a save: lines changed meanwhile keep their account over the new base. */
export function mergeSavedCarriers(
  saved: Array<InvoiceCarrier>,
  left: Array<CarrierLine>,
): Array<CarrierLine> {
  const waiting = new Map(left.map((l) => [l.id, l]))
  return carrierLines(saved).map((fresh) => {
    const l = waiting.get(fresh.id)
    return l ? { ...l, base: fresh.base } : fresh
  })
}

/** What the line's account means, in a sentence (the cell's hover). */
export function carrierHint(
  line: CarrierLine,
  ctx: Pick<Context, 'accounts'>,
): string {
  const name = line.accountId ? ctx.accounts.get(line.accountId)?.name : null
  return name
    ? `這個載具的發票猜從「${name}」付款`
    : '不是付款方式：發票的帳戶從交易猜'
}
