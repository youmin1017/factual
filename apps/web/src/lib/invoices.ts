import { formatAmount } from './money.ts'
import { findCategory } from './register.ts'
import type { Schemas } from './api'
import type { Option } from './form'
import type { InvoiceFacts } from './query.ts'
import type { Context } from './register.ts'

// The 發票 page (ADR-212): one period of the caller's e-invoices, fetched
// from 發票存摺 (ADR-210, ADR-214) and matched to the budget's transactions
// on the server (ADR-211, ADR-217). A line is an invoice and what the owner
// wants of it: the transaction it is recorded on (`on`: an id, NEW for a
// new one, or null; a new one shared with a friend or a group when `split`
// names them, ADR-222; for a transaction paying from 待確認付款, the account
// that paid, ADR-223), whether it is dismissed, what its seller is called
// (`brand`, ADR-215) and whether its items become the note (`itemsNote`,
// ADR-218); how that differs from what is saved is what `:w` sends
// (`invoiceBatch`). Being a wanted state rather than an action, an undo
// laid over what standard mode saved meanwhile sends the opposite
// (ADR-155). Nothing goes into a draft: the lines come from the server
// again. Pure, tested with node.

export type Invoice = Schemas['Invoice']
export type InvoicePage = Schemas['InvoicePage']
export type InvoiceSource = Schemas['InvoiceSource']
export type InvoiceCarrier = Schemas['InvoiceCarrier']
export type InvoiceTransaction = Schemas['InvoiceTransaction']
export type InvoiceBatch = Schemas['InvoiceBatch']
export type InvoiceAction = Schemas['InvoiceAction']
type Friend = Schemas['Friend']
type Group = Schemas['Group']

export type InvoiceColumn =
  | 'date'
  | 'brand'
  | 'items'
  | 'amount'
  | 'carrier'
  | 'status'
  | 'transaction'
  | 'split'
  | 'account'
  | 'category'
  | 'itemsNote'

export const invoiceColumns: Array<InvoiceColumn> = [
  'date',
  'brand',
  'items',
  'amount',
  'carrier',
  'status',
  'transaction',
  'split',
  'account',
  'category',
  'itemsNote',
]

export const invoiceLabels: Record<InvoiceColumn, string> = {
  date: '日期',
  brand: '品牌',
  items: '品項',
  amount: '金額',
  carrier: '載具',
  status: '狀態',
  transaction: '交易',
  account: '帳戶',
  category: '類別',
  split: '分帳',
  itemsNote: '品項→備註',
}

/** The columns of a new transaction's parts. */
export const newColumns: Array<InvoiceColumn> = ['split', 'account', 'category']

/** `on` for a transaction made from the invoice. */
export const NEW = 'new'

/**
 * A friend or group an invoice may be shared with (ADR-222): one whose
 * side is recorded in this budget, so the caller's transaction is here.
 */
export interface SplitParty {
  kind: 'friend' | 'group'
  id: string
  name: string
}

/** The friends and groups recorded in the budget: groups first, archived ones left out. */
export function splitParties(
  budgetId: string,
  friends: Array<Friend>,
  groups: Array<Group>,
): Array<SplitParty> {
  return [
    ...groups
      .filter((g) => g.budgetId === budgetId && !g.archived)
      .map((g) => ({ kind: 'group' as const, id: g.id, name: g.name })),
    ...friends
      .filter((f) => f.budgetId === budgetId)
      .map((f) => ({ kind: 'friend' as const, id: f.id, name: f.displayName })),
  ]
}

export interface InvoiceLine {
  /** The invoice's id. */
  id: string
  /** The invoice as loaded. */
  base: Invoice
  /** Never set: invoices are not deleted here (a BufferLine for undo). */
  deleted: false
  /** The transaction it is to be on: an id, NEW, or null for none. */
  on: string | null
  dismissed: boolean
  /** What the seller is called (ADR-215): a payee, the server's guess until typed. */
  brand: string
  /** Whether the items become the transaction's note; null for the default (`itemsNoteOf`). */
  itemsNote: boolean | null
  /** A new transaction's parts, from the guesses until typed. */
  accountId: string | null
  categoryId: string | null
  /** Whom a new transaction is shared with: a shared expense instead (ADR-222). */
  split: SplitParty | null
}

export function invoiceLines(invoices: Array<Invoice>): Array<InvoiceLine> {
  return invoices.map((inv) => ({
    id: inv.id,
    base: inv,
    deleted: false,
    on: savedOn(inv),
    dismissed: inv.status === 'dismissed',
    brand: inv.brand,
    itemsNote: null,
    // Recorded on a payment still to confirm: none named until typed.
    accountId:
      inv.status === 'recorded' && inv.transaction?.unconfirmed
        ? null
        : inv.guess.accountId,
    categoryId: inv.guess.categoryId,
    split: null,
  }))
}

/** The transaction of the budget the saved invoice is on. */
export function savedOn(inv: Invoice): string | null {
  return inv.status === 'recorded' ? (inv.transaction?.id ?? null) : null
}

export function isChanged(line: InvoiceLine): boolean {
  return (
    line.on !== savedOn(line.base) ||
    line.dismissed !== (line.base.status === 'dismissed') ||
    brandChanged(line) ||
    itemsNoteChanged(line) ||
    payerChanged(line)
  )
}

/**
 * Whether the line's transaction pays from 待確認付款 (ADR-223): a shared
 * expense someone else recorded that the owner paid. Its 帳戶 is then the
 * account that paid, named when the invoice is saved on it.
 */
export function confirmsPayment(line: InvoiceLine): boolean {
  if (line.on === null || line.on === NEW) return false
  return transactionOf(line, line.on)?.unconfirmed === true
}

/** Whether the account that paid is typed for the transaction the invoice is already on. */
export function payerChanged(line: InvoiceLine): boolean {
  return (
    line.on !== null &&
    line.on === savedOn(line.base) &&
    confirmsPayment(line) &&
    line.accountId !== null
  )
}

/** Whether the brand was typed otherwise than the server called it. */
export function brandChanged(line: InvoiceLine): boolean {
  return line.brand.trim() !== line.base.brand
}

/**
 * Whether the items become the note unless the owner says otherwise
 * (ADR-218): for a new transaction, and for one linked now whose note is
 * empty; not when nothing is recorded or the line stays as it is.
 */
export function defaultItemsNote(line: InvoiceLine): boolean {
  if (line.on === NEW) return true
  if (line.on === null || line.on === savedOn(line.base)) return false
  return (transactionOf(line, line.on)?.note.trim() ?? '') === ''
}

export function itemsNoteOf(line: InvoiceLine): boolean {
  return line.itemsNote ?? defaultItemsNote(line)
}

export function itemsNoteChanged(line: InvoiceLine): boolean {
  return line.itemsNote !== null && line.itemsNote !== defaultItemsNote(line)
}

/** Whether 品項→備註 means anything: the line is (or will be) on a transaction. */
export function takesItemsNote(line: InvoiceLine): boolean {
  return line.on !== null && line.base.items.length > 0
}

/** The 品項→備註 tick switched; back to the default when it is that. */
export function toggleItemsNote(line: InvoiceLine): InvoiceLine | string {
  if (!takesItemsNote(line))
    return line.base.items.length === 0
      ? '這張發票沒有品項'
      : '先選要記到哪筆交易'
  const want = !itemsNoteOf(line)
  return {
    ...line,
    itemsNote: want === defaultItemsNote(line) ? null : want,
  }
}

/** Lines changed since: unchanged ones take the newly saved invoice. */
export function mergeSaved(
  saved: Array<Invoice>,
  left: Array<InvoiceLine>,
): Array<InvoiceLine> {
  const waiting = new Map(left.map((l) => [l.id, l]))
  return invoiceLines(saved).map((fresh) => {
    const l = waiting.get(fresh.id)
    return l ? { ...l, base: fresh.base } : fresh
  })
}

export type InvoiceShow = 'todo' | 'all' | 'done' | 'ignored'

/** Whether the phone lists the line: what its buttons ask for, and anything changed. */
export function isShown(line: InvoiceLine, show: InvoiceShow): boolean {
  return isChanged(line) || inShow(line.base, show)
}

/** Whether a saved invoice is among those the phone's buttons list (its count). */
export function inShow(inv: Invoice, show: InvoiceShow): boolean {
  const s = inv.status
  switch (show) {
    case 'all':
      return true
    case 'todo':
      return s === 'suggested' || s === 'unrecorded'
    case 'done':
      return s === 'recorded' || s === 'elsewhere'
    case 'ignored':
      return s === 'dismissed'
  }
}

/** What the line's 狀態 says: what is saved, or what :w will do. */
export function statusText(line: InvoiceLine): string {
  const inv = line.base
  if (line.on !== savedOn(inv)) {
    if (line.on === null) return '將拿掉號碼'
    if (line.on === NEW) return line.split ? '將新增分帳' : '將新增交易'
    const t = transactionOf(line, line.on)
    const to = t && t.numbers.length > 0 ? '將加到交易' : '將記到交易'
    // The account that paid named too (the 帳戶 cell says which).
    return confirmsPayment(line) && line.accountId ? '將記到並確認' : to
  }
  if (line.dismissed !== (inv.status === 'dismissed'))
    return line.dismissed ? '將忽略' : '將恢復'
  if (itemsNoteChanged(line)) return '將寫入品項'
  if (payerChanged(line)) return '將確認付款'
  if (brandChanged(line)) return '將改品牌'
  switch (inv.status) {
    case 'recorded':
      return inv.transaction?.unconfirmed ? '待確認付款' : '已記錄'
    case 'elsewhere':
      return `記在${inv.elsewhere ?? '其他帳本'}`
    case 'dismissed':
      return '已忽略'
    case 'suggested':
      return inv.together.length > 0
        ? `${inv.together.length + 1} 張合計相符`
        : '有相符交易'
    case 'unrecorded':
      return '未記錄'
  }
}

export type StatusTone = 'done' | 'todo' | 'muted' | 'change'

export function statusTone(line: InvoiceLine): StatusTone {
  if (isChanged(line)) return 'change'
  switch (line.base.status) {
    case 'recorded':
    case 'elsewhere':
      return 'done'
    case 'dismissed':
      return 'muted'
    default:
      return 'todo'
  }
}

/** The candidate (or the transaction it is on) with this id. */
export function transactionOf(
  line: InvoiceLine,
  id: string | null,
): InvoiceTransaction | null {
  if (!id || id === NEW) return null
  const inv = line.base
  if (inv.transaction?.id === id) return inv.transaction
  return (
    inv.candidates.find((c) => c.id === id) ??
    inv.others.find((c) => c.id === id) ??
    null
  )
}

/** A transaction as a cell shows it: 11/05 大大超市 · 玉山卡. */
export function describeTransaction(
  t: InvoiceTransaction,
  ctx: Pick<Context, 'accounts'>,
): string {
  const parts = [shortDate(t.date)]
  if (t.payee) parts.push(t.payee)
  const account = ctx.accounts.get(t.accountId)?.name
  return account ? `${parts.join(' ')} · ${account}` : parts.join(' ')
}

/** 2026-11-05 as 11/05. */
export function shortDate(iso: string): string {
  return `${iso.slice(5, 7)}/${iso.slice(8, 10)}`
}

/** Carriers people know by kind; others by the name given in the app. */
const carrierKinds: Record<string, string> = {
  '3J0002': '手機條碼',
  '1K0001': '悠遊卡',
  '1H0001': '一卡通',
}

/** A carrier's kind as people know it, else its type code. */
export function carrierKindText(type: string): string {
  return carrierKinds[type] ?? `其他（${type}）`
}

export function carrierLabel(c: InvoiceCarrier | undefined): string {
  if (!c) return ''
  return carrierKinds[c.type] ?? (c.name || c.type)
}

/** A company's name as people say it: before 股份有限公司 or 有限公司. */
export function companyText(inv: Invoice): string {
  return companyShort(inv.sellerName)
}

export function companyShort(full: string): string {
  const name = full.trim()
  for (const suffix of ['股份有限公司', '有限公司']) {
    const i = name.indexOf(suffix)
    if (i > 0) return name.slice(0, i).trim()
    if (i === 0) return name
  }
  return name
}

/**
 * The 品牌 cell (ADR-215): the brand, and the company after it, dim, when
 * it says something else (果果迪 澐怡商行).
 */
export function brandParts(line: InvoiceLine): {
  brand: string
  company: string
} {
  const company = companyText(line.base)
  const brand = line.brand.trim()
  return { brand, company: company && company !== brand ? company : '' }
}

/** The company in full on hover: its name and tax ID. */
export function companyTitle(inv: Invoice): string {
  return [inv.sellerName, inv.sellerTaxId && `統編 ${inv.sellerTaxId}`]
    .filter(Boolean)
    .join('　')
}

/** Whether the brand is only the server's guess from the invoice (dim). */
export function isBrandGuess(line: InvoiceLine): boolean {
  const inv = line.base
  return (
    !brandChanged(line) && inv.status !== 'recorded' && inv.brands.length === 0
  )
}

/** The brands the 品牌 cell offers: the company's first, then every payee. */
export function brandChoices(
  line: InvoiceLine,
  payees: Array<string>,
): Array<Option & { hint?: string }> {
  const out: Array<Option & { hint?: string }> = []
  const seen = new Set<string>()
  for (const b of line.base.brands) {
    if (seen.has(b)) continue
    seen.add(b)
    out.push({ value: b, label: b, hint: '這家公司' })
  }
  for (const p of payees) {
    if (seen.has(p)) continue
    seen.add(p)
    out.push({ value: p, label: p })
  }
  return out
}

export function itemsText(inv: Invoice): string {
  return inv.items
    .map((it) => (it.quantity === 1 ? it.name : `${it.name} ×${it.quantity}`))
    .join('、')
}

/** An item's amount, which may be a fraction of a dollar or negative (a discount). */
export function itemAmountText(amount: number): string {
  return Number.isInteger(amount) ? formatAmount(amount, 0) : String(amount)
}

const issuedFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** When it was issued, in Taiwan as its day is: 11/05 18:00. */
export function issuedText(inv: Invoice): string {
  const parts = new Map(
    issuedFormat
      .formatToParts(new Date(inv.issuedAt))
      .map((p) => [p.type, p.value]),
  )
  return `${parts.get('month')}/${parts.get('day')} ${parts.get('hour')}:${parts.get('minute')}`
}

export interface InvoiceContext extends Context {
  carriers: Map<string, InvoiceCarrier>
}

/** Whether a new transaction's parts are shown as guesses (dim). */
export function isGuess(line: InvoiceLine): boolean {
  return line.on !== NEW
}

/** Whether the line takes a new transaction's parts: not while it stays on its transaction. */
export function canCreate(line: InvoiceLine): boolean {
  return !(line.base.status === 'recorded' && line.on === savedOn(line.base))
}

export function invoiceCellText(
  line: InvoiceLine,
  col: InvoiceColumn,
  ctx: InvoiceContext,
): string {
  const inv = line.base
  switch (col) {
    case 'date':
      return shortDate(inv.date)
    case 'brand': {
      const { brand, company } = brandParts(line)
      return company ? `${brand} ${company}` : brand
    }
    case 'items':
      return itemsText(inv)
    case 'amount':
      return formatAmount(inv.amount, ctx.minorUnits)
    case 'carrier':
      return carrierLabel(
        inv.carrierId ? ctx.carriers.get(inv.carrierId) : undefined,
      )
    case 'status':
      return statusText(line)
    case 'transaction': {
      if (line.on === NEW) return line.split ? '新增分帳' : '新增交易'
      const t = transactionOf(line, line.on ?? inv.suggestion)
      if (t) return describeTransaction(t, ctx)
      if (inv.status === 'elsewhere' && line.on === null)
        return `記在${inv.elsewhere ?? '其他帳本'}`
      return ''
    }
    case 'itemsNote':
      return takesItemsNote(line) && itemsNoteOf(line) ? '✓' : ''
    case 'account':
      return ctx.accounts.get(shownAccountId(line) ?? '')?.name ?? ''
    case 'category':
      return ctx.categories.get(shownCategoryId(line) ?? '')?.path ?? ''
    case 'split':
      return line.on === NEW && line.split ? line.split.name : ''
  }
}

/**
 * The transaction whose account and category the line shows, read-only
 * (ADR-230): the one it is recorded on or was put on, so a recorded line
 * does not go blank there.
 */
export function shownTransaction(line: InvoiceLine): InvoiceTransaction | null {
  if (showsParts(line)) return null
  return transactionOf(line, line.on)
}

/** The account the 帳戶 cell shows: typed or guessed, else the transaction's. */
export function shownAccountId(line: InvoiceLine): string | null {
  if (showsParts(line) || confirmsPayment(line)) return line.accountId
  return shownTransaction(line)?.accountId ?? null
}

/** The category the 類別 cell shows: typed or guessed, else the transaction's. */
export function shownCategoryId(line: InvoiceLine): string | null {
  if (showsParts(line)) return line.categoryId
  return shownTransaction(line)?.categoryId ?? null
}

/** What the filter (`/`, ADR-230) finds a line by. */
export function invoiceFacts(
  line: InvoiceLine,
  ctx: InvoiceContext,
): InvoiceFacts {
  const inv = line.base
  const payee = transactionOf(line, line.on ?? inv.suggestion)?.payee
  return {
    number: inv.number,
    date: inv.date,
    amount: inv.amount,
    brands: [line.brand, inv.brand, ...(payee ? [payee] : [])],
    sellerName: inv.sellerName,
    sellerTaxId: inv.sellerTaxId,
    items: itemsText(inv),
    carrier: invoiceCellText(line, 'carrier', ctx),
    status: inv.status,
    accountId: shownAccountId(line),
    categoryId: shownCategoryId(line),
  }
}

/** Whether the line's new-transaction cells show anything (guesses or typed). */
export function showsParts(line: InvoiceLine): boolean {
  if (line.on === NEW) return true
  return line.on === null && !line.dismissed && line.base.status !== 'elsewhere'
}

// ---------- what the keys do, each a new line or a message why not

/**
 * The lines `A` takes with this one: those suggested together on the same
 * transaction (ADR-217) and not chosen otherwise yet.
 */
export function togetherIds(
  lines: Array<InvoiceLine>,
  line: InvoiceLine,
): Array<string> {
  const inv = line.base
  if (inv.together.length === 0 || !inv.suggestion) return []
  return lines
    .filter(
      (l) =>
        l.id !== line.id &&
        inv.together.includes(l.base.number) &&
        l.base.suggestion === inv.suggestion &&
        !isChanged(l),
    )
    .map((l) => l.id)
}

/** `A`: the suggestion, or a new transaction from the guesses. */
export function accept(line: InvoiceLine): InvoiceLine | string {
  const inv = line.base
  if (inv.status === 'recorded' && line.on === savedOn(inv))
    return '已經記錄了；dd 拿掉號碼'
  if (inv.status === 'elsewhere' && line.on === null)
    return `已經記在${inv.elsewhere ?? '其他帳本'}；要記在這裡，在交易欄選`
  if (inv.suggestion && line.on !== inv.suggestion)
    return { ...line, on: inv.suggestion, dismissed: false, split: null }
  if (line.on === NEW) return '已經是新增交易；:w 儲存'
  return { ...line, on: NEW, dismissed: false }
}

/** `x`: dismissed (不記錄) or brought back. */
export function toggleDismiss(line: InvoiceLine): InvoiceLine | string {
  if (line.base.status === 'recorded') return '已記錄的不用忽略；dd 拿掉號碼'
  if (line.dismissed) return { ...line, dismissed: false }
  return { ...line, on: null, dismissed: true, split: null }
}

/**
 * `dd`: what was chosen goes back to what is saved; a recorded invoice's
 * number comes off its transaction.
 */
export function takeBack(line: InvoiceLine): InvoiceLine | string {
  if (isChanged(line)) return invoiceLines([line.base])[0]
  if (line.base.status === 'recorded') return { ...line, on: null }
  return '沒有可以拿回的選擇'
}

/** A choice of the 交易 cell's list. */
export function transactionOptions(
  line: InvoiceLine,
  ctx: InvoiceContext,
): Array<Option & { hint?: string }> {
  const inv = line.base
  const out: Array<Option & { hint?: string }> = []
  if (inv.transaction)
    out.push({
      value: inv.transaction.id,
      label: describeTransaction(inv.transaction, ctx),
      hint: '已記錄',
    })
  for (const c of inv.candidates)
    out.push({
      value: c.id,
      label: describeTransaction(c, ctx),
      hint:
        c.id === inv.suggestion && inv.together.length > 0
          ? `和 ${inv.together.length} 張合計相符`
          : c.numbers.length > 0
            ? `加到這筆（已有 ${c.numbers.length} 張）`
            : c.id === inv.suggestion
              ? '相符'
              : c.note || undefined,
    })
  out.push(
    line.split
      ? { value: NEW, label: '新增分帳', hint: `和${line.split.name}` }
      : { value: NEW, label: '新增交易', hint: '用帳戶、類別兩欄' },
  )
  out.push(
    inv.status === 'recorded'
      ? { value: 'none', label: '拿掉號碼' }
      : { value: 'none', label: '不記錄', hint: '忽略' },
  )
  // Of another amount, last (ADR-232): a coupon the seller's invoice does
  // not show, a fee billed apart from what the payment already carries.
  for (const c of inv.others)
    out.push({
      value: c.id,
      label: describeTransaction(c, ctx),
      hint: `金額不同 · 付 ${formatAmount(c.paid, ctx.minorUnits)}${c.numbers.length > 0 ? `，已有 ${c.numbers.length} 張` : ''}`,
    })
  return out
}

/** The 交易 cell picked: a transaction, NEW, or none. */
export function pickTransaction(
  line: InvoiceLine,
  value: string,
): InvoiceLine | string {
  if (value === 'none')
    return line.base.status === 'recorded'
      ? { ...line, on: null, dismissed: false, split: null }
      : { ...line, on: null, dismissed: true, split: null }
  if (value === NEW) return { ...line, on: NEW, dismissed: false }
  if (!transactionOf(line, value)) return '從清單選一筆交易'
  return { ...line, on: value, dismissed: false, split: null }
}

/**
 * The brand typed (ADR-215): it does not change what the line does; empty
 * is the server's again.
 */
export function patchBrand(
  line: InvoiceLine,
  text: string,
): InvoiceLine | string {
  if (line.base.status === 'elsewhere' && line.on === null)
    return `記在${line.base.elsewhere ?? '其他帳本'}：到那個帳本改品牌`
  const t = text.trim()
  if ([...t].length > 64) return '品牌最多 64 個字'
  return { ...line, brand: t === '' ? line.base.brand : t }
}

/** Typing a new transaction's part makes the line a new transaction. */
export function patchPart(
  line: InvoiceLine,
  col: 'account' | 'category',
  text: string,
  ctx: InvoiceContext,
): InvoiceLine | string {
  const t = text.trim()
  // The account that paid a transaction still to confirm (ADR-223).
  if (col === 'account' && confirmsPayment(line)) {
    if (t === '') return { ...line, accountId: null }
    const found = usableAccounts(ctx).find((a) => a.name === t)
    if (!found) return `沒有叫「${t}」的帳戶`
    return { ...line, accountId: found.id }
  }
  if (!canCreate(line)) return '已記錄的發票：dd 拿掉號碼才能另外新增交易'
  const next: InvoiceLine = { ...line, on: NEW, dismissed: false }
  switch (col) {
    case 'account': {
      if (t === '') return { ...next, accountId: null }
      const found = usableAccounts(ctx).find((a) => a.name === t)
      if (!found) return `沒有叫「${t}」的帳戶`
      return { ...next, accountId: found.id }
    }
    case 'category': {
      if (t === '') return { ...next, categoryId: null }
      const found = findCategory(t, usableCategories(ctx))
      if (!found) return `沒有叫「${t}」的類別`
      return { ...next, categoryId: found.id }
    }
  }
}

/** The 分帳 cell's choices: the budget's groups, then its friends. */
export function splitChoices(
  parties: Array<SplitParty>,
): Array<Option & { hint?: string }> {
  return parties.map((p) => ({
    value: `${p.kind}:${p.id}`,
    label: p.name,
    hint: p.kind === 'group' ? '群組' : '朋友',
  }))
}

/**
 * The 分帳 cell typed or picked (ADR-222): a friend or a group makes the
 * line a new shared expense; empty, a new transaction of the caller's own.
 */
export function patchSplit(
  line: InvoiceLine,
  value: string,
  parties: Array<SplitParty>,
): InvoiceLine | string {
  if (!canCreate(line)) return '已記錄的發票：dd 拿掉號碼才能另外記成分帳'
  const t = value.trim()
  const next: InvoiceLine = { ...line, on: NEW, dismissed: false }
  if (t === '') return { ...next, split: null }
  const picked = parties.find((p) => `${p.kind}:${p.id}` === t)
  if (picked) return { ...next, split: picked }
  const named = parties.filter((p) => p.name === t)
  if (named.length === 1) return { ...next, split: named[0] }
  if (named.length > 1) return `有不只一個叫「${t}」，從清單選`
  return `這個帳本沒有叫「${t}」的朋友或群組`
}

export function usableAccounts(ctx: Pick<Context, 'accounts'>) {
  return [...ctx.accounts.values()].filter((a) => !a.closed && !a.splitting)
}

export function usableCategories(ctx: Pick<Context, 'categories'>) {
  return [...ctx.categories.values()].filter((c) => !c.isSystem && !c.archived)
}

/**
 * What :w refuses before sending: a new transaction needs its account; a
 * shared expense one on the budget and a category for the caller's share.
 */
export function invoiceProblem(
  line: InvoiceLine,
  ctx: Pick<Context, 'accounts'>,
): string | null {
  if (confirmsPayment(line) && line.accountId) {
    const account = ctx.accounts.get(line.accountId)
    if (!account) return '帳戶不在這個帳本'
    if (!account.onBudget) return '付款帳戶要是預算內的帳戶'
    return null
  }
  if (line.on !== NEW) return null
  if (!line.accountId)
    return line.split ? '分帳要有付款的帳戶' : '新增交易要有帳戶'
  const account = ctx.accounts.get(line.accountId)
  if (!account) return '帳戶不在這個帳本'
  if (line.split) {
    if (!account.onBudget) return '分帳要從預算內的帳戶付款'
    if (!line.categoryId) return '分帳要有類別（你那一份的）'
    return null
  }
  if (account.onBudget && !line.categoryId) return '預算內的帳戶要有類別'
  return null
}

/**
 * What linking sends of the brand (ADR-215): the brand typed, or the
 * server's for a transaction without a payee; nothing keeps its own.
 */
function linkPayee(line: InvoiceLine, txId: string): string | undefined {
  const brand = line.brand.trim()
  if (brand === '') return undefined
  if (brandChanged(line)) return brand
  return transactionOf(line, txId)?.payee ? undefined : brand
}

/** The account that paid, sent with a link to a payment still to confirm (ADR-223). */
function payerOf(line: InvoiceLine): { accountId?: string } {
  return confirmsPayment(line) && line.accountId
    ? { accountId: line.accountId }
    : {}
}

/** The batch action of a changed line. */
export function actionOf(line: InvoiceLine): InvoiceAction | null {
  const saved = savedOn(line.base)
  const invoiceId = line.id
  const itemsNote = itemsNoteOf(line)
  if (line.on !== saved) {
    if (line.on === null) return { invoiceId, action: 'unlink' }
    if (line.on === NEW && line.split)
      return {
        invoiceId,
        action: 'split',
        ...(line.split.kind === 'group'
          ? { groupId: line.split.id }
          : { friendId: line.split.id }),
        payee: line.brand.trim(),
        accountId: line.accountId ?? undefined,
        categoryId: line.categoryId ?? undefined,
        itemsNote,
      }
    if (line.on === NEW)
      return {
        invoiceId,
        action: 'create',
        payee: line.brand.trim(),
        accountId: line.accountId ?? undefined,
        categoryId: line.categoryId ?? undefined,
        itemsNote,
      }
    return {
      invoiceId,
      action: 'link',
      transactionId: line.on,
      payee: linkPayee(line, line.on),
      ...payerOf(line),
      itemsNote,
    }
  }
  // Staying on its transaction, with its brand, items or the account that
  // paid it written now.
  if (
    saved !== null &&
    (brandChanged(line) || itemsNoteChanged(line) || payerChanged(line))
  )
    return {
      invoiceId,
      action: 'link',
      transactionId: saved,
      payee: brandChanged(line) ? line.brand.trim() : undefined,
      ...payerOf(line),
      itemsNote,
    }
  const wasDismissed = line.base.status === 'dismissed'
  if (line.dismissed !== wasDismissed)
    return { invoiceId, action: line.dismissed ? 'dismiss' : 'restore' }
  return null
}

/** The brand a line teaches without recording it (InvoiceBatch.brands). */
export function brandOf(line: InvoiceLine): string | null {
  if (!brandChanged(line)) return null
  const a = actionOf(line)
  if (
    a &&
    (a.action === 'link' || a.action === 'create' || a.action === 'split')
  )
    return null
  return line.brand.trim()
}

export function invoiceBatch(
  lines: Array<InvoiceLine>,
  carriers: Map<string, string | null> = new Map(),
): InvoiceBatch {
  const actions = lines
    .map(actionOf)
    .filter((a): a is InvoiceAction => a !== null)
  const brands = lines.flatMap((l) => {
    const payee = brandOf(l)
    return payee === null ? [] : [{ invoiceId: l.id, payee }]
  })
  return {
    actions,
    brands,
    carriers: [...carriers].map(([carrierId, accountId]) => ({
      carrierId,
      accountId,
    })),
  }
}

/** The server's problem codes in the page's words. */
export const invoiceProblemMessages: Record<string, string> = {
  not_found: '找不到這張發票或這筆交易',
  transaction_required: '選一筆交易',
  invalid_payee_name: '品牌最多 64 個字',
  not_a_purchase: '期初餘額和餘額調整沒有發票',
  not_matchable: '只有新台幣的帳本能記發票',
  account_required: '新增交易要有帳戶',
  unknown_account: '帳戶不在這個帳本',
  unknown_category: '類別不在這個帳本',
  category_required: '預算內的帳戶要有類別',
  category_not_allowed: '預算外的帳戶不用類別',
  duplicate_id: '同一張發票改了兩次',
  invoice_taken: '這張發票剛被記到別的交易',
  party_required: '選一個朋友或群組',
  other_budget: '你和他們的分帳記在別的帳本',
  group_archived: '群組已封存，取消封存後才能記分帳',
  account_not_on_budget: '付款帳戶要是預算內、沒關閉的帳戶',
  description_required: '分帳要有品牌或品項',
  too_long: '品牌或品項太長',
  invalid_shares: '分帳的成員不對',
}

/** The period n periods after p (before, for a negative n): 11512 → 11602. */
export function shiftPeriod(p: string, n: number): string {
  if (!isPeriod(p)) return p
  const year = Number(p.slice(0, 3)) + 1911
  const month = Number(p.slice(3)) - 2 // the pair's first month, 0-based
  const first = year * 12 + month + 2 * n
  const y = Math.floor(first / 12)
  const m = (first % 12) + 2
  return `${String(y - 1911).padStart(3, '0')}${String(m).padStart(2, '0')}`
}

export function isPeriod(p: string): boolean {
  return /^[0-9]{3}(02|04|06|08|10|12)$/.test(p)
}

/** 11512 as 115年 11–12月. */
export function periodText(p: string): string {
  if (!isPeriod(p)) return p
  const m = Number(p.slice(3))
  return `${Number(p.slice(0, 3))}年 ${m - 1}–${m}月`
}

/** What `:period` takes: 11510, or a month as 2026-09 or 9. */
export function parsePeriod(text: string, current: string): string | null {
  const t = text.trim()
  if (isPeriod(t)) return t
  const ym = /^(\d{4})-(\d{1,2})$/.exec(t)
  const year = ym ? Number(ym[1]) : Number(current.slice(0, 3)) + 1911
  const month = ym ? Number(ym[2]) : /^\d{1,2}$/.test(t) ? Number(t) : NaN
  if (!(month >= 1 && month <= 12)) return null
  const even = month % 2 === 0 ? month : month + 1
  return `${String(year - 1911).padStart(3, '0')}${String(even).padStart(2, '0')}`
}

/** A line's account choices, as the completion list shows them. */
export function accountChoices(ctx: Pick<Context, 'accounts'>): Array<Option> {
  return usableAccounts(ctx).map((a) => ({ value: a.name, label: a.name }))
}

export function categoryChoices(
  ctx: Pick<Context, 'categories'>,
): Array<Option> {
  return usableCategories(ctx).map((c) => ({ value: c.path, label: c.path }))
}

/**
 * Where `gx` goes: the register of the account the line's transaction paid
 * from, filtered to it (ADR-194): by number once the invoice is on it, else
 * by its day. Null for a new transaction or none.
 */
export function registerLink(
  line: InvoiceLine,
): { accountId: string; q: string } | null {
  const inv = line.base
  const t =
    transactionOf(line, line.on) ??
    (line.on === NEW
      ? null
      : transactionOf(line, inv.transaction?.id ?? inv.suggestion))
  if (!t) return null
  const q =
    inv.status === 'recorded' && t.id === inv.transaction?.id
      ? `inv:${inv.number}`
      : `date:${t.date}`
  return { accountId: t.accountId, q }
}

// ---------- carriers (`:carrier`): which account a carrier pays from

/** The account each carrier pays from, as wanted: saved, then changed by `:carrier`. */
export function carrierWants(
  carriers: Array<InvoiceCarrier>,
): Map<string, string | null> {
  return new Map(carriers.map((c) => [c.id, c.accountId]))
}

/** What `:w` sends of the carriers: those wanted otherwise than saved. */
export function carrierChanges(
  wants: Map<string, string | null>,
  carriers: Array<InvoiceCarrier>,
): Map<string, string | null> {
  const out = new Map<string, string | null>()
  for (const c of carriers) {
    const want = wants.get(c.id)
    if (want !== undefined && want !== c.accountId) out.set(c.id, want)
  }
  return out
}

/**
 * After `:carrier`: lines of that carrier whose account is still the guess
 * take the carrier's account as their guess (the server guesses so from
 * then on, ADR-211).
 */
export function withCarrierAccount(
  lines: Array<InvoiceLine>,
  carrierId: string,
  accountId: string | null,
): Array<InvoiceLine> {
  return lines.map((l) =>
    l.base.carrierId === carrierId &&
    accountId !== null &&
    l.accountId === l.base.guess.accountId &&
    l.accountId !== accountId
      ? { ...l, accountId }
      : l,
  )
}

/** `:carrier 帳戶`: the account by name, or none (`:carrier` alone). */
export function carrierAccount(
  text: string,
  ctx: Pick<Context, 'accounts'>,
): { accountId: string | null } | string {
  const t = text.trim()
  if (t === '') return { accountId: null }
  const found = usableAccounts(ctx).find((a) => a.name === t)
  if (!found) return `沒有叫「${t}」的帳戶`
  return { accountId: found.id }
}

// ---------- the key to 發票存摺 (ADR-210)

/** Days from one ISO day to another. */
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
}

/** A moment as the reader's 12/05 09:30. */
export function shortMoment(iso: string): string {
  const d = new Date(iso)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** The source in a sentence, and whether it needs the owner. */
export function sourceText(
  source: InvoiceSource,
  now: Date,
): [text: string, tone: 'info' | 'error'] {
  switch (source.status) {
    case 'none':
      return ['還沒有連結發票存摺', 'info']
    case 'invalid':
      return ['發票存摺不再接受這把金鑰，請到設定換一把', 'error']
    case 'expired':
      return [
        `金鑰已在 ${source.expiresOn ?? ''} 到期，請到設定換一把`,
        'error',
      ]
  }
  const parts = [`已連結發票存摺（金鑰 …${source.keyHint}）`]
  let tone: 'info' | 'error' = 'info'
  if (source.expiresOn) {
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const left = daysBetween(today, source.expiresOn)
    parts.push(left <= 7 ? `${left} 天後到期` : `${source.expiresOn} 到期`)
    if (left <= 7) tone = 'error'
  }
  if (source.syncedAt) parts.push(`${shortMoment(source.syncedAt)} 取得`)
  else parts.push('還沒取得發票')
  let text = parts.join('，')
  if (source.error) {
    text += `；上次失敗：${source.error}`
    tone = 'error'
  }
  return [text, tone]
}

/**
 * Where the invoice is recorded or would be, for the panel under the list
 * (ADR-255): the main thing first, then what the cells have no room for.
 */
export function recordTexts(
  line: InvoiceLine,
  ctx: InvoiceContext,
): Array<string> {
  const inv = line.base
  if (line.on === NEW) return [choiceText(line, ctx), ...noteText(line, null)]
  if (line.on !== null) {
    const t = transactionOf(line, line.on)
    if (!t) return [choiceText(line, ctx)]
    const saved = line.on === savedOn(inv)
    return [
      saved && !payerChanged(line)
        ? `記在 ${describeTransaction(t, ctx)}`
        : choiceText(line, ctx),
      ...transactionTexts(t, inv, ctx),
      ...noteText(line, t),
    ]
  }
  if (line.dismissed) return ['不記錄']
  if (savedOn(inv) !== null) return ['從交易拿掉號碼，交易留著']
  if (inv.status === 'elsewhere') return [`記在${inv.elsewhere ?? '其他帳本'}`]
  const t = transactionOf(line, inv.suggestion)
  if (!t) return ['沒有相符的交易', `採用建議會新增：${newParts(line, ctx)}`]
  return [
    `有相符交易：${describeTransaction(t, ctx)}`,
    ...(inv.together.length > 0
      ? [`和 ${inv.together.join('、')} 合計相符`]
      : []),
    ...transactionTexts(t, inv, ctx),
    ...noteText(line, t),
  ]
}

/** A transaction's category, and what else it says beside this invoice. */
function transactionTexts(
  t: InvoiceTransaction,
  inv: Invoice,
  ctx: InvoiceContext,
): Array<string> {
  const category = ctx.categories.get(t.categoryId ?? '')?.path
  const others = t.numbers.filter((n) => n !== inv.number)
  return [
    ...(category ? [`類別：${category}`] : []),
    ...(t.paid !== inv.amount
      ? [`這筆付了 ${formatAmount(t.paid, ctx.minorUnits)}`]
      : []),
    ...(others.length > 0 ? [`同一筆還有 ${others.join('、')}`] : []),
  ]
}

/** The transaction's note, or that the items replace it (ADR-218). */
function noteText(
  line: InvoiceLine,
  t: InvoiceTransaction | null,
): Array<string> {
  if (takesItemsNote(line) && itemsNoteOf(line)) return ['備註：用品項']
  return t?.note.trim() ? [`備註：${t.note.trim()}`] : []
}

/** A new transaction from the line: 大大 · 玉山卡 · 飲食. */
function newParts(line: InvoiceLine, ctx: InvoiceContext): string {
  const parts = [line.brand || '（沒有品牌）']
  if (line.split) parts.push(`和${line.split.name}`)
  parts.push(ctx.accounts.get(line.accountId ?? '')?.name ?? '（選帳戶）')
  const category = ctx.categories.get(line.categoryId ?? '')?.path
  if (category) parts.push(category)
  return parts.join(' · ')
}

/** What a line's choice does, in a sentence (the phone's 採用建議). */
export function choiceText(line: InvoiceLine, ctx: InvoiceContext): string {
  if (line.on === NEW)
    return `${line.split ? '新增分帳' : '新增交易'}：${newParts(line, ctx)}`
  const t = transactionOf(line, line.on)
  if (t) {
    const payer = confirmsPayment(line)
      ? ctx.accounts.get(line.accountId ?? '')?.name
      : undefined
    return `記到 ${describeTransaction(t, ctx)}${payer ? `，從${payer}付款` : ''}`
  }
  return line.dismissed ? '不記錄' : '還沒記錄'
}
