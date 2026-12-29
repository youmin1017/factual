import { Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CreditCardIcon,
  RefreshCwIcon,
  TrophyIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CommandLine } from '#/components/command-line'
import { Hints } from '#/components/hints'
import { PreviewPanel } from '#/components/preview-panel'
import { StandardBar } from '#/components/standard-bar'
import { Checkbox } from '#/components/ui/checkbox'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '#/components/ui/context-menu'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { gridLayout } from '#/lib/grid-layout'
import {
  NEW,
  accept,
  accountChoices,
  brandChoices,
  brandParts,
  canCreate,
  carrierAccount,
  carrierChanges,
  carrierLabel,
  carrierWants,
  categoryChoices,
  companyTitle,
  confirmsPayment,
  invoiceBatch,
  invoiceCellText,
  invoiceColumns,
  invoiceFacts,
  invoiceLabels,
  invoiceLines,
  invoiceProblem,
  invoiceProblemMessages,
  isBrandGuess,
  isChanged,
  isGuess,
  issuedText,
  itemAmountText,
  itemsNoteOf,
  mergeSaved,
  parsePeriod,
  patchBrand,
  patchPart,
  patchSplit,
  payerChanged,
  periodText,
  pickTransaction,
  recordTexts,
  registerLink,
  savedOn,
  shiftPeriod,
  shortMoment,
  shownTransaction,
  showsParts,
  splitChoices,
  statusTone,
  takeBack,
  takesItemsNote,
  togetherIds,
  toggleDismiss,
  toggleItemsNote,
  transactionOf,
  transactionOptions,
  withCarrierAccount,
} from '#/lib/invoices'
import { formatAmount } from '#/lib/money'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import { rankCell } from '#/lib/register'
import { plainWords } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, invoiceKeys, invoiceStandard } from '../register/key-help'
import {
  EXTEND,
  clickOf,
  pressedBeside,
  useLineDrag,
} from '../register/use-grid-mouse'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import type { GridLayout } from '#/lib/grid-layout'
import type {
  InvoiceCarrier,
  InvoiceColumn,
  InvoiceContext,
  InvoiceLine,
  InvoicePage,
  SplitParty,
} from '#/lib/invoices'
import type { Key, Keymap } from '#/lib/keymap'
import type { InvoiceFacts } from '#/lib/query'
import type { Context } from '#/lib/register'
import type { Suggestion } from '../register/cell-editor'
import type { Click } from '../register/use-grid-mouse'

// The 發票 page's grid (ADR-212): one period of the caller's invoices,
// matched on the server (ADR-211, ADR-217). A line's choice (the
// transaction it is to be on, a new one, or none; dismissed or not), its
// brand (ADR-215) and whether its items become the note (ADR-218) wait in
// the buffer until :w, which sends every change in one batch; standard
// mode (ADR-155) ticks, clicks and saves as it goes. A new transaction
// whose 分帳 names a friend or a group is a shared expense (ADR-222).
// Nothing is kept in a
// draft: every line comes from the server again. A period not fetched
// lately is fetched when the grid opens (ADR-214).

const ROW_HEIGHT = 32
const GUTTER = 28
const STANDARD_GUTTER = 52
const widths: Record<InvoiceColumn, number> = {
  date: 60,
  brand: 160,
  items: 150,
  amount: 76,
  carrier: 76,
  status: 104,
  transaction: 184,
  account: 104,
  category: 132,
  split: 96,
  itemsNote: 84,
}
const stretch: Partial<Record<InvoiceColumn, number>> = {
  items: 0.35,
  transaction: 0.3,
  brand: 0.15,
  category: 0.2,
}

/** How narrow a column may get before the grid scrolls sideways. */
const narrowest: Partial<Record<InvoiceColumn, number>> = {
  brand: 116,
  items: 80,
  carrier: 72,
  status: 72,
  transaction: 112,
  account: 84,
  category: 96,
  split: 60,
  itemsNote: 76,
}

type Layout = GridLayout<InvoiceColumn>

const layoutOf = (room: number, gutter: number): Layout =>
  gridLayout({
    columns: invoiceColumns,
    widths,
    narrowest,
    stretch,
    gutter,
    room,
  })

type Mode = 'normal' | 'visual' | 'insert' | 'command'

interface Message {
  text: string
  tone: 'info' | 'error'
}

interface Range {
  from: number
  to: number
}

/** A step of the history: the lines and the carriers' accounts, as wanted. */
interface Step {
  lines: Array<InvoiceLine>
  wants: Map<string, string | null>
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(invoiceKeys)

const editableColumns = new Set<InvoiceColumn>([
  'brand',
  'transaction',
  'account',
  'category',
  'split',
  'itemsNote',
])
const transactionCol = invoiceColumns.indexOf('transaction')
const brandCol = invoiceColumns.indexOf('brand')

/** What a cell holds while typed in: the brand alone, without the company. */
function editText(line: InvoiceLine, col: InvoiceColumn, ctx: InvoiceContext) {
  return col === 'brand' ? line.brand : invoiceCellText(line, col, ctx)
}

/** What a save did to a line, for the message after it. */
function savedKind(l: InvoiceLine) {
  if (l.on !== savedOn(l.base))
    return l.on === null
      ? 'off'
      : l.on === NEW
        ? l.split
          ? 'shared'
          : 'made'
        : 'recorded'
  if (l.dismissed !== (l.base.status === 'dismissed'))
    return l.dismissed ? 'ignored' : 'back'
  if (payerChanged(l)) return 'confirmed'
  return 'named'
}

const toneClass = {
  done: 'text-positive',
  todo: 'text-foreground',
  muted: 'text-muted-foreground',
  change: 'text-kraft-ink',
}

export function InvoiceGrid({
  budgetId,
  page,
  ctx: base,
  payees,
  parties,
  keymap,
  readOnly,
  reload,
  onSaved,
  onPeriod,
  onCarriers,
  onQuit,
  filter,
  match,
  filterInput,
}: {
  budgetId: string
  /** The period's invoices, as last loaded. */
  page: InvoicePage
  ctx: Context
  /** The budget's payees' names, offered in 品牌. */
  payees: Array<string>
  /** The friends and groups recorded in the budget, offered in 分帳. */
  parties: Array<SplitParty>
  keymap: Keymap
  /** A viewer: the lines are shown, nothing is changed. */
  readOnly: boolean
  /** Fetches the period again. */
  reload: () => Promise<InvoicePage>
  /** After a save: what recording transactions changes elsewhere. */
  onSaved: () => Promise<void>
  /** Goes to another period (the grid is made again for it). */
  onPeriod: (period: string) => void
  /** The carriers' list (ADR-216). */
  onCarriers: () => void
  onQuit: () => void
  /** The filter in force (ADR-230), '' for none. */
  filter: string
  /** Which invoices the filter keeps; null for every one. */
  match: ((f: InvoiceFacts) => boolean) | null
  /** The filter bar's field, which `/` goes to. */
  filterInput: React.RefObject<HTMLInputElement | null>
}) {
  const navigate = useNavigate()
  const standard = useStandardMode()
  const [room, setRoom] = useState(0)
  const layout = layoutOf(room, standard ? STANDARD_GUTTER : GUTTER)
  const [lines, setLines] = useState<Array<InvoiceLine>>(() =>
    invoiceLines(page.invoices),
  )
  const [carriers, setCarriers] = useState<Array<InvoiceCarrier>>(page.carriers)
  const [wants, setWants] = useState(() => carrierWants(page.carriers))
  /** Lines changed on this visit: shown whatever the filter says. */
  const [stay, setStay] = useState<Set<string>>(new Set())
  const [filtered, setFiltered] = useState(filter)
  const [cursor, setCursor] = useState({ row: 0, col: transactionCol })
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(null)
  const [problems, setProblems] = useState<Map<string, string>>(new Map())
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [help, setHelp] = useState(false)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [savedAt, setSavedAt] = useState<number | null>(null)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLElement>(null)
  const history = useRef<{ undo: Array<Step>; redo: Array<Step> }>({
    undo: [],
    redo: [],
  })
  const pending = useRef({ count: '', op: '' })
  const commandIds = useRef<Array<string> | null>(null)
  const tickFrom = useRef(0)
  const tried = useRef('')
  const latest = useRef({ lines, wants })
  const fetched = useRef(false)

  const ctx: InvoiceContext = {
    ...base,
    carriers: new Map(carriers.map((c) => [c.id, c])),
  }
  // Another filter starts from the top, keeping only what it finds.
  if (filtered !== filter) {
    setFiltered(filter)
    setStay(new Set())
    setTicked(new Set())
    setCursor((c) => ({ ...c, row: 0 }))
  }
  const visible = lines.filter(
    (l) =>
      !match || match(invoiceFacts(l, ctx)) || isChanged(l) || stay.has(l.id),
  )
  const carrierSending = carrierChanges(wants, carriers)
  const dirty = lines.filter(isChanged).length + carrierSending.size
  const current = visible.at(cursor.row)
  const column = invoiceColumns[cursor.col]
  const selection: Range | null =
    mode === 'visual'
      ? {
          from: clamp(Math.min(anchor, cursor.row)),
          to: clamp(Math.max(anchor, cursor.row)),
        }
      : null

  useEffect(() => {
    setEditorStatus({ mode, dirty, standard })
  }, [mode, dirty, standard])
  useEffect(() => () => setEditorStatus(null), [])
  useEffect(() => {
    if (mode === 'normal' && !help)
      gridRef.current?.focus({ preventScroll: true })
  }, [mode, help])
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setRoom(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    latest.current = { lines, wants }
  }, [lines, wants])
  const scroll = useGridScroll(scrollRef, { line: cursor.row })
  // A period not fetched lately is fetched once when it is opened (ADR-214).
  useEffect(() => {
    if (fetched.current || !page.fetchDue || page.source.status !== 'ok') return
    fetched.current = true
    void sync(true)
  })

  // Standard mode saves as it goes (ADR-155): the line being typed in and
  // lines with problems wait; the same changes are not tried twice.
  useEffect(() => {
    if (!standard || readOnly || saving || mode === 'command') return
    const except = mode === 'insert' ? (current?.id ?? null) : null
    const waiting = lines.filter((l) => isChanged(l) && l.id !== except)
    if (waiting.length === 0 && carrierSending.size === 0) return
    const signature = JSON.stringify([waiting, [...carrierSending]])
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // ---------- buffer changes

  function change(next: Array<InvoiceLine>, nextWants = wants) {
    history.current.undo.push({ lines, wants })
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    const before = new Map(lines.map((l) => [l.id, l]))
    const touched = next.filter((l) => before.get(l.id) !== l).map((l) => l.id)
    if (touched.length > 0) setStay((s) => new Set([...s, ...touched]))
    setLines(next)
    setWants(nextWants)
  }

  /** Lines replaced by id. */
  function replaced(updates: Array<InvoiceLine>): Array<InvoiceLine> {
    const byId = new Map(updates.map((l) => [l.id, l]))
    return lines.map((l) => byId.get(l.id) ?? l)
  }

  function clearProblems(ids: Iterable<string>) {
    const rest = new Map(problems)
    let any = false
    for (const id of ids) any = rest.delete(id) || any
    if (any) setProblems(rest)
  }

  /**
   * A step of the history laid over what is saved now (rebaseLines'
   * rule, ADR-155): each line keeps the step's choice over the invoice as
   * now saved, so standard mode's undo sends the opposite; invoices
   * fetched since stay as they are.
   */
  function restore(step: Step): Step {
    const byId = new Map(step.lines.map((l) => [l.id, l]))
    return {
      lines: lines.map((l) => {
        const s = byId.get(l.id)
        return s ? { ...s, base: l.base } : l
      }),
      wants: step.wants,
    }
  }

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push({ lines, wants })
    const back = restore(prev)
    setLines(back.lines)
    setWants(back.wants)
    say('已復原')
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push({ lines, wants })
    const forth = restore(next)
    setLines(forth.lines)
    setWants(forth.wants)
    say('已重做')
  }

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plainWords(text) : text, tone })
  }

  function tell(vim: string, plain: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plain : vim, tone })
  }

  function clamp(row: number, length = visible.length) {
    return Math.max(0, Math.min(row, length - 1))
  }

  function moveTo(row: number, col: number) {
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, invoiceColumns.length - 1)),
    })
  }

  function idsIn({ from, to }: Range): Array<string> {
    return visible.slice(from, to + 1).map((l) => l.id)
  }

  function linesOf(ids: Array<string>): Array<InvoiceLine> {
    const set = new Set(ids)
    return lines.filter((l) => set.has(l.id))
  }

  /** The ticked lines (standard mode), else the selection, else the cursor's line. */
  function targetIds(): Array<string> {
    if (standard && ticked.size > 0)
      return visible.filter((l) => ticked.has(l.id)).map((l) => l.id)
    if (selection) return idsIn(selection)
    return current ? [current.id] : []
  }

  function refused(): boolean {
    if (!readOnly) return false
    say('你只能檢視這個帳本，不能記錄發票', 'error')
    return true
  }

  // ---------- operations on lines by id (ADR-154)

  /**
   * Applies a choice to each line, saying how many took it and, when some
   * could not, why the first one could not.
   */
  function applyEach(
    ids: Array<string>,
    fn: (line: InvoiceLine) => InvoiceLine | string,
    done: (n: number) => [vim: string, plain: string],
  ) {
    if (refused()) return
    const targets = linesOf(ids)
    if (targets.length === 0) return say('這一期沒有發票', 'error')
    const updated: Array<InvoiceLine> = []
    let why = ''
    for (const l of targets) {
      const next = fn(l)
      if (typeof next === 'string') why ||= next
      else if (JSON.stringify(next) !== JSON.stringify(l)) updated.push(next)
    }
    setTicked(new Set())
    if (updated.length === 0)
      return say(why || '沒有改變', why ? 'error' : 'info')
    change(replaced(updated))
    clearProblems(updated.map((l) => l.id))
    const [vim, plain] = done(updated.length)
    const rest = targets.length - updated.length
    const tail = why && rest > 0 ? `；${rest} 張沒有改：${why}` : ''
    tell(vim + tail, plain + tail)
  }

  /**
   * `A`: the suggestion, or a new transaction from the guesses; invoices
   * suggested together on one transaction go with it (ADR-217).
   */
  function acceptLines(ids: Array<string>) {
    const all = new Set(ids)
    for (const l of linesOf(ids))
      for (const id of togetherIds(lines, l)) all.add(id)
    applyEach([...all], accept, (n) => [
      `${n} 張採用建議（:w 儲存）`,
      `${n} 張採用建議`,
    ])
  }

  /** 品項→備註: switched on each line (ADR-218), on when some are off. */
  function itemsNoteLines(ids: Array<string>) {
    const targets = linesOf(ids).filter(takesItemsNote)
    const on = targets.some((l) => !itemsNoteOf(l))
    applyEach(
      ids,
      (l) => {
        if (!takesItemsNote(l)) return toggleItemsNote(l)
        return itemsNoteOf(l) === on ? l : toggleItemsNote(l)
      },
      (n) =>
        on
          ? [
              `${n} 張的品項會寫進交易的備註（:w 儲存）`,
              `${n} 張的品項會寫進交易的備註`,
            ]
          : [`${n} 張不改備註（:w 儲存）`, `${n} 張不改備註`],
    )
  }

  /** `x`: dismissed, or brought back when all are. */
  function dismissLines(ids: Array<string>) {
    const targets = linesOf(ids)
    const back =
      targets.length > 0 &&
      targets.every((l) => l.dismissed || l.base.status === 'recorded')
    applyEach(
      ids,
      (l) =>
        back
          ? l.dismissed
            ? { ...l, dismissed: false }
            : '已記錄的不用恢復'
          : l.dismissed
            ? l
            : toggleDismiss(l),
      (n) =>
        back
          ? [`${n} 張恢復待處理（:w 儲存）`, `${n} 張恢復待處理`]
          : [`${n} 張不記錄（:w 儲存；再 x 恢復）`, `${n} 張不記錄`],
    )
  }

  /** `dd`: the choice taken back; a recorded number comes off its transaction. */
  function takeBackLines(ids: Array<string>) {
    applyEach(ids, takeBack, (n) => [
      `${n} 張拿回（已記錄的會在 :w 時拿掉號碼，交易留著）`,
      `${n} 張拿回`,
    ])
  }

  /** `gx`: the register of the line's transaction, filtered to it (ADR-194). */
  function openTransaction(line = current) {
    if (!line) return say('這一期沒有發票', 'error')
    const to = registerLink(line)
    if (!to)
      return say(
        line.on === NEW ? '新增的交易要 :w 之後才有' : '還沒有對應的交易',
        'error',
      )
    void navigate({
      to: '/b/$budgetId/accounts/$accountId',
      params: { budgetId, accountId: to.accountId },
      search: { q: to.q },
    })
  }

  /** `:carrier 帳戶`: the line's carrier pays from that account here. */
  function setCarrier(ids: Array<string>, text: string) {
    if (refused()) return
    const chosen = linesOf(ids)
      .map((l) => l.base.carrierId)
      .filter((c): c is string => c !== null)
    if (chosen.length === 0) return say('這張發票沒有載具', 'error')
    const account = carrierAccount(text, ctx)
    if (typeof account === 'string') return say(account, 'error')
    const next = new Map(wants)
    let moved = lines
    for (const c of new Set(chosen)) {
      next.set(c, account.accountId)
      moved = withCarrierAccount(moved, c, account.accountId)
    }
    change(moved, next)
    const names = [...new Set(chosen)]
      .map((c) => carrierLabel(ctx.carriers.get(c)))
      .join('、')
    const name = account.accountId
      ? ctx.accounts.get(account.accountId)?.name
      : null
    tell(
      name
        ? `${names} 從「${name}」付款：以後它的發票猜這個帳戶（:w 儲存）`
        : `${names} 不是付款方式（:w 儲存）`,
      name ? `${names} 從「${name}」付款` : `${names} 不是付款方式`,
    )
  }

  /** `:carriers`: the carriers' list, once nothing waits to be saved. */
  function goCarriers() {
    if (dirty > 0 && !standard)
      return say(`還有 ${dirty} 個未儲存（:w 儲存，:e! 放棄）`, 'error')
    onCarriers()
  }

  /** `[` `]` and `:period`: another period, once nothing waits to be saved. */
  function goPeriod(period: string) {
    if (period > page.currentPeriod) return say('還沒到這一期', 'error')
    if (period === page.period) return say(`已經是 ${periodText(period)}`)
    if (dirty > 0 && !standard)
      return say(`還有 ${dirty} 個未儲存（:w 儲存，:e! 放棄）`, 'error')
    onPeriod(period)
  }

  /**
   * `:sync`: the shown period fetched now; `auto` when the grid opens on a
   * period not fetched lately. What was chosen meanwhile stays.
   */
  async function sync(auto = false) {
    if (!auto && dirty > 0 && !standard)
      return say(`還有 ${dirty} 個未儲存（:w 儲存，:e! 放棄）`, 'error')
    say(`向發票存摺取 ${periodText(page.period)} 的發票…`)
    try {
      const { error } = await api.POST('/invoice-source/sync', {
        params: { query: { period: page.period } },
      })
      if (error) return say(apiErrorMessage(error), 'error')
      const fresh = await reload()
      setLines(
        mergeSaved(fresh.invoices, latest.current.lines.filter(isChanged)),
      )
      setCarriers(fresh.carriers)
      say(`已取得：這一期 ${fresh.invoices.length} 張發票`)
    } catch {
      say('無法連線至伺服器', 'error')
    }
  }

  // ---------- cells

  /** Why a cell cannot be typed in (what it is, for those that are read), or null. */
  function editable(line: InvoiceLine, col: InvoiceColumn): string | null {
    const inv = line.base
    switch (col) {
      case 'date':
        return '日期是發票上的，不能修改'
      case 'items':
        return inv.items.length > 0
          ? '品項是發票上的，不能修改'
          : '這張發票沒有品項'
      case 'amount':
        return '金額是發票上的，不能修改'
      case 'carrier': {
        const c = inv.carrierId ? ctx.carriers.get(inv.carrierId) : undefined
        if (!c) return '這張發票沒有載具'
        const from = wants.get(c.id)
        const name = from ? ctx.accounts.get(from)?.name : null
        return name
          ? `${carrierLabel(c)}從「${name}」付款；:carrier 帳戶 改`
          : `${carrierLabel(c)}：:carrier 帳戶 說它從哪個帳戶付款`
      }
      case 'status':
        return '狀態跟著「交易」變'
    }
    if (readOnly) return '你只能檢視這個帳本，不能記錄發票'
    if (!page.matchable) return '只有新台幣的帳本能記發票'
    if (col === 'brand')
      return inv.status === 'elsewhere' && line.on === null
        ? `記在${inv.elsewhere ?? '其他帳本'}：到那個帳本改品牌`
        : null
    if (col === 'itemsNote')
      return takesItemsNote(line)
        ? null
        : inv.items.length === 0
          ? '這張發票沒有品項'
          : '先選要記到哪筆交易，才能把品項寫進備註'
    // The account that paid a payment still to confirm (ADR-223).
    if (col === 'account' && confirmsPayment(line)) return null
    if (col !== 'transaction' && !canCreate(line))
      return '已記錄的發票：dd 拿掉號碼才能另外新增交易'
    return null
  }

  function startInsertAt(index: number, colIndex: number, clear = false) {
    const line = visible.at(index)
    const col = invoiceColumns[colIndex]
    if (!line) return say('這一期沒有發票')
    setCursor({ row: index, col: colIndex })
    const reason = editable(line, col)
    if (reason) return say(reason, editableColumns.has(col) ? 'error' : 'info')
    if (col === 'itemsNote') return itemsNoteLines([line.id])
    setEdit(clear ? '' : editText(line, col, ctx))
    setPick(0)
    setNavigated(false)
    setMode('insert')
  }

  /** The cell's text when typing in it began: Enter on it unchanged changes nothing. */
  const own = mode === 'insert' && current ? editText(current, column, ctx) : ''

  function suggestions(): Array<Suggestion> {
    if (mode !== 'insert' || !current) return []
    switch (column) {
      case 'transaction':
        return rankCell(
          transactionOptions(current, ctx),
          edit,
          own,
          (o) => o.label,
        ).map((o) => ({ value: o.value, label: o.label, hint: o.hint }))
      case 'brand':
        return rankCell(
          brandChoices(current, payees),
          edit,
          own,
          (o) => o.label,
          8,
        ).map((o) => ({ value: o.value, label: o.label, hint: o.hint }))
      case 'account':
        return rankCell(accountChoices(ctx), edit, own, (o) => o.label)
      case 'category':
        return rankCell(categoryChoices(ctx), edit, own, (o) => o.label)
      case 'split':
        return rankCell(splitChoices(parties), edit, own, (o) => o.label).map(
          (o) => ({ value: o.value, label: o.label, hint: o.hint }),
        )
      default:
        return []
    }
  }

  /** The option Enter takes: the one moved to, else the one typed, else the first. */
  function takenIndex(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    if (navigated) return Math.min(pick, options.length - 1)
    if (edit === '') return -1
    const exact = options.findIndex((o) => o.label === edit)
    if (exact >= 0) return exact
    // The cell's own text that is no option (記在…) takes nothing; a brand
    // is free text: Enter keeps what is typed.
    if (edit === own) return -1
    return column === 'brand' ? -1 : 0
  }

  function chosenText(): string {
    const options = suggestions()
    const i = takenIndex(options)
    return i >= 0 ? options[i].value : edit
  }

  /** Keeps what the cell took; null when it cannot be kept. */
  function commitCell(value: string, picked = navigated): InvoiceLine | null {
    if (!current) return null
    if (column === 'transaction') {
      // Enter on the transaction highlighted takes it; on what is no
      // option (nothing typed, the cell's own 記在…) changes nothing.
      const option =
        value === NEW || value === 'none' || transactionOf(current, value)
      if (!option && !picked && (edit === '' || edit === own)) return current
    } else if (!picked && edit === own) return current
    const next =
      column === 'transaction'
        ? pickTransaction(current, value)
        : column === 'brand'
          ? patchBrand(current, value)
          : column === 'account' || column === 'category'
            ? patchPart(current, column, value, ctx)
            : column === 'split'
              ? patchSplit(current, value, parties)
              : current
    if (typeof next === 'string') {
      say(next, 'error')
      return null
    }
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      change(replaced([next]))
      clearProblems([current.id])
    }
    setMessage(null)
    return next
  }

  /** Keeps the cell and goes on; false when what was typed cannot be kept. */
  function finishCell(move: 'stay' | 'next' | 'prev'): boolean {
    const line = commitCell(chosenText())
    if (!line) return false
    if (move === 'stay') {
      setMode('normal')
      return true
    }
    let col = cursor.col
    for (;;) {
      col += move === 'next' ? 1 : -1
      const c = invoiceColumns.at(col)
      if (col < 0 || !c) {
        setMode('normal')
        return true
      }
      if (editableColumns.has(c) && c !== 'itemsNote' && !editable(line, c))
        break
    }
    setCursor((at) => ({ ...at, col }))
    setEdit(editText(line, invoiceColumns[col], ctx))
    setPick(0)
    setNavigated(false)
    return true
  }

  /**
   * Enter or `i` on a cell: the brand and the choice's cells are typed,
   * 品項→備註 is switched; the rest say what they are.
   */
  function actOnCell(index: number, col: number, clear = false) {
    startInsertAt(index, col, clear)
  }

  // ---------- saving

  /**
   * Saves the changes (:w). Standard mode leaves out `except`, the line
   * being typed in, and lines with problems.
   */
  async function save(except: string | null = null): Promise<boolean> {
    if (refused()) return false
    const found = new Map<string, string>()
    for (const l of lines) {
      if (l.id === except || !isChanged(l)) continue
      const p = invoiceProblem(l, ctx)
      if (p) found.set(l.id, p)
    }
    if (found.size > 0) {
      setProblems(found)
      if (!standard) {
        const first = visible.findIndex((l) => found.has(l.id))
        if (first >= 0) setCursor((c) => ({ ...c, row: first }))
        const firstId = lines.find((l) => found.has(l.id))?.id ?? ''
        say(`${found.size} 張有問題，沒有儲存：${found.get(firstId)}`, 'error')
        return false
      }
    }
    const sending = lines.filter(
      (l) => l.id !== except && !found.has(l.id) && isChanged(l),
    )
    const carriersSent = carrierChanges(wants, carriers)
    if (sending.length === 0 && carriersSent.size === 0) {
      if (!standard && found.size === 0) say('沒有需要儲存的變更')
      return found.size === 0
    }
    const sent = new Map(sending.map((l) => [l.id, JSON.stringify(l)]))
    setSaving(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/invoices/batch',
        {
          params: { path: { budgetId } },
          body: invoiceBatch(sending, carriersSent),
        },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const fromServer = new Map<string, string>()
        for (const p of error.errors) {
          const words =
            invoiceProblemMessages[p.code] ?? errorCodeMessage(p.code)
          fromServer.set(
            p.id,
            carriersSent.has(p.id) ? `載具：${words}` : words,
          )
        }
        setProblems(fromServer)
        const first = [...fromServer.values()][0]
        say(`${fromServer.size} 個有問題，沒有儲存：${first}`, 'error')
        return false
      }
      if (!data) {
        say(apiErrorMessage(error), 'error')
        return false
      }
      const [fresh] = await Promise.all([reload(), onSaved()])
      const now = latest.current
      const left = now.lines.filter(
        (l) => isChanged(l) && sent.get(l.id) !== JSON.stringify(l),
      )
      setLines(mergeSaved(fresh.invoices, left))
      setCarriers(fresh.carriers)
      const nextWants = carrierWants(fresh.carriers)
      for (const [id, want] of now.wants) {
        const was = carriers.find((c) => c.id === id)?.accountId
        const meanwhile = carriersSent.has(id)
          ? carriersSent.get(id) !== want
          : want !== was
        if (meanwhile) nextWants.set(id, want)
      }
      setWants(nextWants)
      setProblems(found)
      if (!standard) history.current = { undo: [], redo: [] }
      const count = (kind: ReturnType<typeof savedKind>) =>
        sending.filter((l) => savedKind(l) === kind).length
      const recorded = count('recorded')
      const made = count('made')
      const shared = count('shared')
      const off = count('off')
      const ignored = count('ignored')
      const back = count('back')
      const named = count('named')
      const confirmed = count('confirmed')
      const done = [
        recorded ? `記到交易 ${recorded} 張` : '',
        made ? `新增交易 ${made} 筆` : '',
        shared ? `新增分帳 ${shared} 筆` : '',
        off ? `拿掉號碼 ${off} 張` : '',
        ignored ? `不記錄 ${ignored} 張` : '',
        back ? `恢復 ${back} 張` : '',
        named ? `改品牌或備註 ${named} 張` : '',
        confirmed ? `確認付款帳戶 ${confirmed} 張` : '',
        carriersSent.size ? `載具 ${carriersSent.size} 個` : '',
      ]
        .filter(Boolean)
        .join('、')
      if (standard) setSavedAt(Date.now())
      else say(`已儲存：${done}`)
      return true
    } catch {
      say('無法連線至伺服器', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function discard() {
    const fresh = await reload()
    change(invoiceLines(fresh.invoices), carrierWants(fresh.carriers))
    setCarriers(fresh.carriers)
    setProblems(new Map())
    say('已放棄所有未儲存的變更（u 可以復原）')
  }

  async function runCommand(raw: string) {
    const cmd = raw.trim()
    const ids = commandIds.current ?? (current ? [current.id] : [])
    commandIds.current = null
    setMode('normal')
    setCommand('')
    const [name, ...rest] = cmd.split(/\s+/)
    const arg = rest.join(' ')
    if (cmd === 'w') await save()
    else if (cmd === 'wq' || cmd === 'x') {
      if (await save()) onQuit()
    } else if (cmd === 'q') {
      if (dirty > 0)
        say(`還有 ${dirty} 個未儲存（:w 儲存，:q! 放棄並離開）`, 'error')
      else onQuit()
    } else if (cmd === 'q!') onQuit()
    else if (cmd === 'e!') await discard()
    else if (cmd === 'accept') acceptLines(ids)
    else if (cmd === 'ignore') dismissLines(ids)
    else if (cmd === 'items') itemsNoteLines(ids)
    else if (cmd === 'carriers') goCarriers()
    else if (name === 'period') {
      if (arg === '') return goPeriod(page.currentPeriod)
      const p = parsePeriod(arg, page.currentPeriod)
      if (!p) return say(`看不懂「${arg}」：例如 11510、2026-09`, 'error')
      goPeriod(p)
    } else if (name === 'carrier') setCarrier(ids, arg)
    else if (cmd === 'sync') await sync()
    else if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^\d+$/.test(cmd)) moveTo(Number(cmd) - 1, cursor.col)
    else if (cmd) say(`不認得的指令：${cmd}`, 'error')
  }

  // ---------- keys

  function startVisual() {
    if (visible.length === 0) return
    setAnchor(cursor.row)
    setMode('visual')
  }

  function runNormal(k: Key): boolean {
    if (saving) return false
    const p = pending.current
    const visual = mode === 'visual'
    if (/^[0-9]$/.test(k) && !(k === '0' && p.count === '')) {
      p.count += k
      return true
    }
    const count = Math.max(1, Number(p.count || '1'))
    const done = (fn: () => void): true => {
      setMessage((m) => (m?.tone === 'error' ? m : null))
      fn()
      pending.current = { count: '', op: '' }
      return true
    }
    const counted = idsIn({ from: cursor.row, to: cursor.row + count - 1 })
    const chosen = () => {
      const ids = selection ? idsIn(selection) : counted
      if (visual) setMode('normal')
      return ids
    }
    if (p.op) {
      const op = p.op + k
      if (op === 'dd') return done(() => takeBackLines(counted))
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
      if (op === 'gx') return done(() => openTransaction())
      const dir = p.op === '<C-w>' ? windowDirection(k) : null
      if (dir) return done(() => movePane(dir, gridRef.current))
      pending.current = { count: '', op: '' }
      return true
    }
    switch (k) {
      case 'j':
      case '<Down>':
        return done(() => moveTo(cursor.row + count, cursor.col))
      case 'k':
      case '<Up>':
        return done(() => moveTo(cursor.row - count, cursor.col))
      case 'l':
      case '<Right>':
      case 'w':
      case '<Tab>':
        return done(() => moveTo(cursor.row, cursor.col + count))
      case 'h':
      case '<Left>':
      case 'b':
      case '<S-Tab>':
        return done(() => moveTo(cursor.row, cursor.col - count))
      case '0':
      case '^':
        return done(() => moveTo(cursor.row, 0))
      case '$':
        return done(() => moveTo(cursor.row, invoiceColumns.length - 1))
      case 'G':
        return done(() =>
          moveTo(p.count ? count - 1 : visible.length - 1, cursor.col),
        )
      case '<C-d>':
        return done(() => moveTo(cursor.row + scroll.half(), cursor.col))
      case '<C-u>':
        return done(() => moveTo(cursor.row - scroll.half(), cursor.col))
      case '<C-f>':
      case '<PageDown>':
        return done(() => moveTo(cursor.row + scroll.page(), cursor.col))
      case '<C-b>':
      case '<PageUp>':
        return done(() => moveTo(cursor.row - scroll.page(), cursor.col))
      case '<C-e>':
      case '<C-y>':
        return done(() => {
          const to = scroll.scrollLines(k === '<C-e>' ? count : -count)
          if (to !== null) moveTo(to, cursor.col)
        })
      case 'g':
      case '<C-w>':
        pending.current = { count: p.count, op: k }
        return true
      case ':':
        return done(() => {
          if (visual && selection) {
            commandIds.current = idsIn(selection)
            setMode('normal')
          }
          setCommand('')
          setMode('command')
        })
      case '?':
        return done(() => setHelp(true))
      case '/':
        return done(() => {
          if (visual) setMode('normal')
          filterInput.current?.focus()
          filterInput.current?.select()
        })
      case '<C-s>':
      case '<D-s>':
        return done(() => {
          if (visual) setMode('normal')
          void save()
        })
      case 'A':
        return done(() => acceptLines(chosen()))
      case 'x':
        return done(() => dismissLines(chosen()))
      case '[':
        return done(() => goPeriod(shiftPeriod(page.period, -count)))
      case ']':
        return done(() => goPeriod(shiftPeriod(page.period, count)))
    }
    if (visual) {
      switch (k) {
        case '<Esc>':
        case '<C-c>':
        case 'v':
        case 'V':
          return done(() => setMode('normal'))
        case 'd':
        case 'D':
          return done(() => takeBackLines(chosen()))
        default:
          pending.current = { count: '', op: '' }
          return false
      }
    }
    switch (k) {
      case 'v':
      case 'V':
        return done(startVisual)
      case 'd':
        pending.current = { count: p.count, op: k }
        return true
      case 'i':
      case 'a':
      case '<CR>':
      case '<F2>':
        return done(() => actOnCell(cursor.row, cursor.col))
      case 'c':
      case 's':
        return done(() => actOnCell(cursor.row, cursor.col, true))
      case 'u':
        return done(undo)
      case '<C-r>':
        return done(redo)
      case '<Esc>':
        return done(() => setMessage(null))
      default:
        pending.current = { count: '', op: '' }
        return false
    }
  }

  function runInsert(k: Key): boolean {
    const options = suggestions()
    switch (k) {
      case '<C-n>':
      case '<Down>':
        setPick(nextPick(options.length, takenIndex(options), 1))
        setNavigated(true)
        return true
      case '<C-p>':
      case '<Up>':
        setPick(nextPick(options.length, takenIndex(options), -1))
        setNavigated(true)
        return true
      case '<Tab>':
        finishCell('next')
        return true
      case '<S-Tab>':
        finishCell('prev')
        return true
      case '<CR>':
        finishCell('stay')
        return true
      case '<Esc>':
        // Nothing typed or moved to: the cell stays as it was.
        if (!navigated && edit === own) setMode('normal')
        else if (commitCell(chosenText())) setMode('normal')
        return true
      case '<C-c>':
        setMode('normal')
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (finishCell('stay')) void save()
        return true
      default:
        if ([...k].length === 1) {
          setEdit((e) => e + k)
          setPick(0)
          setNavigated(false)
          return true
        }
        return false
    }
  }

  function runCommandKey(k: Key): boolean {
    switch (k) {
      case '<CR>':
        void runCommand(command)
        return true
      case '<Esc>':
      case '<C-c>':
        commandIds.current = null
        setMode('normal')
        setCommand('')
        return true
      case '<BS>':
        if (command !== '') return false
        commandIds.current = null
        setMode('normal')
        return true
      default:
        if ([...k].length === 1) {
          setCommand((c) => c + k)
          return true
        }
        return false
    }
  }

  // ---------- standard mode (ADR-155)

  function tickRange(from: number, to: number) {
    const lo = clamp(Math.min(from, to))
    const hi = clamp(Math.max(from, to))
    setTicked(new Set(visible.slice(lo, hi + 1).map((l) => l.id)))
  }

  function toggleTick(index: number) {
    const line = visible.at(index)
    if (!line) return
    const next = new Set(ticked)
    if (next.has(line.id)) next.delete(line.id)
    else next.add(line.id)
    setTicked(next)
    tickFrom.current = index
  }

  /** Keeps what is typed in the cell; false when it cannot be kept. */
  function leaveCell(): boolean {
    if (mode !== 'insert') return true
    if (!commitCell(chosenText())) return false
    setMode('normal')
    return true
  }

  /** A click on a cell: standard mode types in it at once; Vim mode moves there. */
  function pickCell(index: number, col: number, click: Click) {
    if (!leaveCell()) return
    if (standard) {
      setCursor({ row: index, col })
      if (click.extend) return tickRange(tickFrom.current, index)
      if (click.toggle) return toggleTick(index)
      tickFrom.current = index
      return actOnCell(index, col)
    }
    if (click.extend) {
      if (mode !== 'visual') setAnchor(cursor.row)
      setMode('visual')
      setCursor({ row: index, col })
      gridRef.current?.focus({ preventScroll: true })
      return
    }
    setMode('normal')
    setCursor({ row: index, col })
    if (click.enter) actOnCell(index, col)
  }

  function standardKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    const step = (to: number) => {
      if (e.shiftKey) tickRange(tickFrom.current, to)
      else tickFrom.current = clamp(to)
      moveTo(to, cursor.col)
    }
    if (ctrl) {
      switch (e.key.toLowerCase()) {
        case 'z':
          if (e.shiftKey) redo()
          else undo()
          return true
        case 'y':
          redo()
          return true
        case 'a':
          setTicked(new Set(visible.map((l) => l.id)))
          return true
        case 's':
          tried.current = ''
          void save()
          return true
        case 'f':
          filterInput.current?.focus()
          filterInput.current?.select()
          return true
        default:
          return false
      }
    }
    if (e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
        step(cursor.row + 1)
        return true
      case 'ArrowUp':
        step(cursor.row - 1)
        return true
      case 'ArrowRight':
        moveTo(cursor.row, cursor.col + 1)
        return true
      case 'ArrowLeft':
        moveTo(cursor.row, cursor.col - 1)
        return true
      case 'Tab':
        moveTo(cursor.row, cursor.col + (e.shiftKey ? -1 : 1))
        return true
      case 'Enter':
      case 'F2':
        actOnCell(cursor.row, cursor.col)
        return true
      case ' ':
        toggleTick(cursor.row)
        return true
      case 'Delete':
      case 'Backspace':
        takeBackLines(targetIds())
        return true
      case 'Escape':
        setTicked(new Set())
        setMessage(null)
        return true
      case ':':
        commandIds.current = ticked.size > 0 ? targetIds() : null
        setCommand('')
        setMode('command')
        return true
    }
    // Typing a character in a cell of the choice starts it with that.
    if ([...e.key].length === 1 && editableColumns.has(column)) {
      actOnCell(cursor.row, cursor.col, true)
      setEdit(e.key)
      return true
    }
    return false
  }

  function standardEditKey(e: React.KeyboardEvent): boolean {
    const options = suggestions()
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      if (finishCell('stay')) {
        tried.current = ''
        void save()
      }
      return true
    }
    if (ctrl || e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const down = e.key === 'ArrowDown'
        if (options.length > 0) return runInsert(down ? '<Down>' : '<Up>')
        if (finishCell('stay')) moveTo(cursor.row + (down ? 1 : -1), cursor.col)
        return true
      }
      case 'Tab':
        finishCell(e.shiftKey ? 'prev' : 'next')
        return true
      case 'Enter':
        finishCell('stay')
        return true
      case 'Escape':
        return runInsert('<C-c>')
    }
    return false
  }

  /** The context menu opens on a line: on the ticked ones if it is one of them. */
  function onContextLine(e: React.MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-row-id]')
    const index = el ? visible.findIndex((l) => l.id === el.dataset.rowId) : -1
    if (index < 0) return
    if (!leaveCell()) return
    if (standard) {
      if (!ticked.has(visible[index].id)) setTicked(new Set())
    } else if (mode === 'visual') {
      if (selection && index >= selection.from && index <= selection.to) return
      setMode('normal')
    }
    setCursor((c) => ({ ...c, row: index }))
  }

  function lineMenu() {
    const ids = targetIds()
    const chosen = linesOf(ids)
    const one = chosen.length === 1 ? chosen[0] : null
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') setMode('normal')
      void run()
    }
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    const count = chosen.length > 1 ? ` ${chosen.length} 張` : ''
    const allDismissed =
      chosen.length > 0 &&
      chosen.every((l) => l.dismissed || l.base.status === 'recorded')
    return (
      <ContextMenuContent
        className="w-60"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (mode !== 'insert' && mode !== 'command')
            gridRef.current?.focus({ preventScroll: true })
        }}
      >
        {chosen.length > 0 && !readOnly && (
          <>
            <ContextMenuItem onSelect={act(() => acceptLines(ids))}>
              採用建議{count}
              {keys('A')}
            </ContextMenuItem>
            {one && (
              <ContextMenuItem
                onSelect={act(() => {
                  startInsertAt(visible.indexOf(one), transactionCol)
                })}
              >
                選交易…{keys('Enter')}
              </ContextMenuItem>
            )}
            {one && (
              <ContextMenuItem
                onSelect={act(() => {
                  startInsertAt(visible.indexOf(one), brandCol)
                })}
              >
                改品牌…
              </ContextMenuItem>
            )}
            <ContextMenuItem
              disabled={!chosen.some(takesItemsNote)}
              onSelect={act(() => itemsNoteLines(ids))}
            >
              品項寫進備註{count}
              {keys(':items')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={act(() => dismissLines(ids))}>
              {allDismissed ? '恢復待處理' : '不記錄'}
              {count}
              {keys('x')}
            </ContextMenuItem>
          </>
        )}
        {one && (
          <ContextMenuItem
            disabled={!registerLink(one)}
            onSelect={act(() => openTransaction(one))}
          >
            開啟交易{keys('gx')}
          </ContextMenuItem>
        )}
        {one?.base.carrierId && !readOnly && (
          <ContextMenuItem
            onSelect={act(() => {
              commandIds.current = [one.id]
              const from = wants.get(one.base.carrierId ?? '')
              setCommand(
                `carrier ${from ? (ctx.accounts.get(from)?.name ?? '') : ''}`,
              )
              setMode('command')
            })}
          >
            載具的付款帳戶…{keys(':carrier')}
          </ContextMenuItem>
        )}
        {chosen.length > 0 && !readOnly && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant={
                chosen.some((l) => !isChanged(l)) ? 'destructive' : 'default'
              }
              onSelect={act(() => takeBackLines(ids))}
            >
              {chosen.every(isChanged) ? '拿回選擇' : '拿回選擇或拿掉號碼'}
              {count}
              {keys('dd', 'Delete')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    )
  }

  useLineDrag(
    scrollRef,
    !standard && (mode === 'normal' || mode === 'visual')
      ? (line) => pickCell(line, cursor.col, EXTEND)
      : null,
  )

  const feed = useKeyFeed(keymap, 'invoices', (k) => {
    if (mode === 'insert') return runInsert(k)
    if (mode === 'command') return runCommandKey(k)
    return runNormal(k)
  })

  // ---------- render

  const options = suggestions()
  const problem = current ? problems.get(current.id) : undefined
  const hidden = lines.length - visible.length

  const button =
    'inline-flex h-7 items-center gap-1 rounded-md px-2 hover:bg-accent disabled:pointer-events-none disabled:opacity-40'
  // Buttons keep the grid's focus (and its cell editor) on mousedown.
  const keep = (e: React.MouseEvent) => e.preventDefault()

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="上一期"
            title={standard ? '上一期' : '上一期 ['}
            className={button}
            onMouseDown={keep}
            onClick={() => goPeriod(shiftPeriod(page.period, -1))}
          >
            <ChevronLeftIcon className="size-4" />
          </button>
          <span className="min-w-32 text-center font-medium">
            {periodText(page.period)}
          </span>
          <button
            type="button"
            aria-label="下一期"
            title={standard ? '下一期' : '下一期 ]'}
            className={button}
            disabled={page.period >= page.currentPeriod}
            onMouseDown={keep}
            onClick={() => goPeriod(shiftPeriod(page.period, 1))}
          >
            <ChevronRightIcon className="size-4" />
          </button>
          {page.source.status === 'ok' && (
            <button
              type="button"
              className={cn(button, 'text-muted-foreground')}
              title={
                (page.fetchedAt
                  ? `${shortMoment(page.fetchedAt)} 取得過；`
                  : '這一期還沒取得過；') +
                (standard ? '立刻取得這一期' : '立刻取得這一期 :sync')
              }
              onMouseDown={keep}
              onClick={() => void sync()}
            >
              <RefreshCwIcon className="size-3.5" />
              取得
            </button>
          )}
          <button
            type="button"
            className={cn(button, 'text-muted-foreground')}
            title={
              standard
                ? '載具清單：設定每個載具從哪個帳戶付款'
                : '載具清單 :carriers'
            }
            onMouseDown={keep}
            onClick={goCarriers}
          >
            <CreditCardIcon className="size-3.5" />
            載具
          </button>
        </div>
      </div>
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="張"
          actions={
            readOnly
              ? []
              : [
                  { label: '採用建議', run: () => acceptLines(targetIds()) },
                  { label: '不記錄', run: () => dismissLines(targetIds()) },
                  {
                    label: '品項→備註',
                    run: () => itemsNoteLines(targetIds()),
                  },
                  {
                    label: '拿回',
                    run: () => takeBackLines(targetIds()),
                    destructive: true,
                  },
                ]
          }
          onUntick={() => setTicked(new Set())}
          savedAt={savedAt}
        />
      )}
      <div
        ref={gridRef}
        tabIndex={0}
        role="grid"
        aria-label="發票"
        aria-rowcount={visible.length}
        data-pane="invoices"
        data-editor
        onKeyDown={
          mode === 'normal'
            ? standard
              ? (e) => {
                  if (standardKey(e)) e.preventDefault()
                }
              : feed.onNormalKeyDown
            : mode === 'visual'
              ? feed.onVisualKeyDown
              : undefined
        }
        className="group flex min-h-0 flex-1 flex-col rounded-md border border-rule outline-none"
      >
        <ContextMenu modal={false}>
          <ContextMenuTrigger asChild>
            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-auto"
              onContextMenu={onContextLine}
              onMouseDown={(e) => {
                // A click beside the lines keeps what is typed.
                if (!pressedBeside(e)) return
                if (mode === 'visual') setMode('normal')
                if (mode !== 'insert') return
                e.preventDefault()
                if (leaveCell()) gridRef.current?.focus({ preventScroll: true })
              }}
            >
              <div style={{ width: layout.width }} className="relative">
                <div
                  role="row"
                  data-head
                  className="sticky top-0 z-20 grid border-b border-rule bg-card text-xs text-muted-foreground"
                  style={{
                    gridTemplateColumns: layout.template,
                    height: ROW_HEIGHT,
                  }}
                >
                  {standard ? (
                    <span className="flex items-center pl-2">
                      <Checkbox
                        aria-label="全選"
                        checked={
                          visible.length > 0 && ticked.size === visible.length
                            ? true
                            : ticked.size > 0
                              ? 'indeterminate'
                              : false
                        }
                        onMouseDown={(e) => {
                          e.preventDefault()
                          if (e.button !== 0) return
                          setTicked(
                            ticked.size === visible.length
                              ? new Set()
                              : new Set(visible.map((l) => l.id)),
                          )
                        }}
                        onClick={(e) => e.preventDefault()}
                        onKeyDown={(e) => e.preventDefault()}
                        tabIndex={-1}
                      />
                    </span>
                  ) : (
                    <span />
                  )}
                  {invoiceColumns.map((c) => (
                    <span
                      key={c}
                      role="columnheader"
                      className={cn(
                        'flex items-center px-2 whitespace-nowrap',
                        c === 'amount' && 'justify-end',
                      )}
                    >
                      {invoiceLabels[c]}
                    </span>
                  ))}
                </div>

                {visible.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    {lines.length === 0
                      ? page.source.status === 'none'
                        ? '還沒有連結發票存摺：到設定的「發票」填入金鑰。'
                        : `${periodText(page.period)}沒有發票。`
                      : `${periodText(page.period)}沒有符合篩選的發票（另有 ${hidden} 張）。`}
                    {lines.length === 0 && page.source.status === 'none' && (
                      <Link
                        to="/settings/invoices"
                        className="ml-1 text-foreground underline underline-offset-4"
                      >
                        前往設定
                      </Link>
                    )}
                  </p>
                )}

                <div
                  style={{ height: visible.length * ROW_HEIGHT }}
                  className="relative"
                >
                  {selection && (
                    <div
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 border-l-2 border-kraft bg-kraft/15"
                      style={{
                        top: selection.from * ROW_HEIGHT,
                        height:
                          (selection.to - selection.from + 1) * ROW_HEIGHT,
                      }}
                    />
                  )}
                  {current && (
                    <>
                      <div
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 bg-accent/50"
                        style={{
                          top: cursor.row * ROW_HEIGHT,
                          height: ROW_HEIGHT,
                        }}
                      />
                      {mode !== 'insert' && (
                        <div
                          aria-hidden
                          className="pointer-events-none absolute z-10 border-2 border-kraft/40 group-focus:border-kraft"
                          style={{
                            top: cursor.row * ROW_HEIGHT,
                            left: layout.lefts[column],
                            width: layout.widths[column],
                            height: ROW_HEIGHT,
                          }}
                        />
                      )}
                    </>
                  )}

                  {visible.map((l, index) => (
                    <InvoiceRow
                      key={l.id}
                      budgetId={budgetId}
                      line={l}
                      index={index}
                      layout={layout}
                      ctx={ctx}
                      problem={problems.get(l.id)}
                      ticked={standard ? ticked.has(l.id) : null}
                      onTick={(shift) => {
                        if (!leaveCell()) return
                        if (shift) tickRange(tickFrom.current, index)
                        else toggleTick(index)
                      }}
                      onPick={(col, click) => pickCell(index, col, click)}
                    />
                  ))}

                  {mode === 'insert' && current && (
                    <div
                      data-cell-editor
                      className="absolute z-30"
                      style={{
                        top: cursor.row * ROW_HEIGHT,
                        left: layout.lefts[column],
                        width: layout.widths[column],
                      }}
                    >
                      <CellEditor
                        inputRef={inputRef}
                        value={edit}
                        label={invoiceLabels[column]}
                        width={layout.widths[column]}
                        // Transactions with what they paid beside them.
                        minListWidth={column === 'transaction' ? 380 : 240}
                        options={feed.waiting ? [] : options}
                        pick={takenIndex(options)}
                        onChange={(value) => {
                          setEdit(value)
                          setPick(0)
                          setNavigated(false)
                        }}
                        onKeyDown={(e) => {
                          if (!standard)
                            return feed.onInsertKeyDown(e, (n) =>
                              setEdit(
                                eraseBeforeCaret(inputRef.current, edit, n),
                              ),
                            )
                          if (e.nativeEvent.isComposing) return
                          if (standardEditKey(e)) e.preventDefault()
                        }}
                        onChoose={(i) => {
                          // A clicked option is taken, as Enter takes it.
                          if (commitCell(options[i].value, true))
                            setMode('normal')
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </ContextMenuTrigger>
          {lineMenu()}
        </ContextMenu>
        {current && (
          <InvoiceInFull
            key={current.id}
            line={current}
            ctx={ctx}
            problem={problem}
            // Keeps what is typed, or stays in the cell when it cannot.
            onMouseDown={(e) => {
              if (!leaveCell()) e.preventDefault()
            }}
          />
        )}
      </div>

      <KeyHelp
        standard={standard}
        extra={invoiceStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={invoiceKeys}
      />

      <div className="flex h-8 shrink-0 items-center font-mono text-sm">
        {mode === 'command' ? (
          <CommandLine
            value={command}
            onChange={setCommand}
            onKeyDown={feed.onTextKeyDown}
            commands={COMMANDS}
          />
        ) : saving ? (
          <span className="text-muted-foreground">儲存中…</span>
        ) : message ? (
          <span
            role={message.tone === 'error' ? 'alert' : 'status'}
            className={cn(
              'truncate',
              message.tone === 'error'
                ? 'text-destructive'
                : 'text-muted-foreground',
            )}
          >
            {message.text}
          </span>
        ) : (
          <Hints
            text={
              selection
                ? `已選 ${selection.to - selection.from + 1} 張 · A 採用 · x 不記錄 · d 拿回 · ? 快捷鍵`
                : standard
                  ? '點「交易」選交易 · 點「品牌」改品牌 · 右鍵更多動作 · 改完自動儲存'
                  : 'A 採用 · Enter 選交易 · x 不記錄 · dd 拿回 · gx 開啟交易 · [ ] 換期 · :w 儲存 · ? 快捷鍵'
            }
          />
        )}
      </div>
    </div>
  )
}

/** How many items stand under each other in the panel without scrolling. */
const ITEM_ROWS = 4

/**
 * The cursor's invoice in full (ADR-255): what was bought beside where it is
 * recorded, or would be; what is wrong with the line, once there is anything.
 */
function InvoiceInFull({
  line,
  ctx,
  problem,
  onMouseDown,
}: {
  line: InvoiceLine
  ctx: InvoiceContext
  problem: string | undefined
  onMouseDown: (e: React.MouseEvent) => void
}) {
  const inv = line.base
  const { brand, company } = brandParts(line)
  const [record, ...details] = recordTexts(line, ctx)
  return (
    <PreviewPanel
      label="發票內容"
      title={
        <>
          {brand || inv.sellerName}
          <span className="ml-2 text-xs font-normal text-muted-foreground">
            {[
              (company || inv.sellerName !== brand) && inv.sellerName,
              inv.sellerTaxId && `統編 ${inv.sellerTaxId}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </>
      }
      facts={[
        issuedText(inv),
        inv.number,
        invoiceCellText(line, 'carrier', ctx),
        inv.prize > 0 && `中獎 ${formatAmount(inv.prize, 0)} 元`,
      ]}
      onMouseDown={onMouseDown}
    >
      <div className="mt-1 grid grid-cols-[minmax(0,38rem)_minmax(22rem,1fr)] items-start gap-x-6">
        {inv.items.length > 0 ? (
          // As on a receipt: down one column, then down the next.
          <ul
            className={cn(
              'grid grid-flow-col gap-x-10',
              // One column has room for longer names, its amounts still near.
              inv.items.length > ITEM_ROWS ? 'grid-cols-2' : 'max-w-96',
            )}
            style={{
              gridTemplateRows: `repeat(${Math.max(ITEM_ROWS, Math.ceil(inv.items.length / 2))}, auto)`,
            }}
          >
            {inv.items.map((item, i) => (
              <li
                key={i}
                className="grid grid-cols-[minmax(0,1fr)_auto_minmax(3.5rem,auto)] gap-x-2"
              >
                <span className="break-words">{item.name}</span>
                <span className="amount text-muted-foreground">
                  {item.quantity !== 1 && `×${item.quantity}`}
                </span>
                <span className="amount text-right">
                  {itemAmountText(item.amount)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">這張發票沒有品項</p>
        )}
        <div className="min-h-22 min-w-0 border-l border-rule pl-6 break-words">
          {problem && (
            <p role="alert" className="text-destructive">
              {problem}
            </p>
          )}
          <p className={toneClass[statusTone(line)]}>{record}</p>
          {details.map((d) => (
            <p
              key={d}
              className="text-xs leading-relaxed text-muted-foreground"
            >
              {d}
            </p>
          ))}
        </div>
      </div>
    </PreviewPanel>
  )
}

function InvoiceRow({
  budgetId,
  line,
  index,
  layout,
  ctx,
  problem,
  ticked,
  onTick,
  onPick,
}: {
  budgetId: string
  line: InvoiceLine
  index: number
  layout: Layout
  ctx: InvoiceContext
  problem: string | undefined
  /** Standard mode's tick box: whether it is ticked; null in Vim mode. */
  ticked: boolean | null
  onTick: (shift: boolean) => void
  onPick: (col: number, click: Click) => void
}) {
  const inv = line.base
  const changed = isChanged(line)
  const marker = problem ? '!' : changed ? '~' : ''
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  const text = (c: InvoiceColumn) => invoiceCellText(line, c, ctx)
  const link = registerLink(line)
  // The suggestion is shown dim until it is chosen; so are the guesses.
  const suggestionOnly =
    line.on === null &&
    inv.status !== 'recorded' &&
    transactionOf(line, inv.suggestion) !== null
  const guess = isGuess(line) && showsParts(line)
  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      data-row-id={line.id}
      data-line={index}
      className={cn(
        'absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
        line.dismissed && !changed && 'text-muted-foreground',
        ticked && 'bg-kraft/15',
        ticked !== null && 'cursor-text',
      )}
      style={{
        top: index * ROW_HEIGHT,
        height: ROW_HEIGHT,
        gridTemplateColumns: layout.template,
      }}
      onMouseDown={(e) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>(
          '[data-col]',
        )
        if (!target || (e.target as HTMLElement).closest('a')) return
        e.preventDefault()
        if (e.button !== 0) return
        onPick(Number(target.dataset.col), clickOf(e))
      }}
    >
      <span
        onMouseDown={
          ticked === null
            ? undefined
            : (e) => {
                e.preventDefault()
                e.stopPropagation()
                if (e.button === 0) onTick(e.shiftKey)
              }
        }
        className={cn(
          'flex items-center justify-center gap-1.5 font-mono text-xs',
          problem ? 'text-destructive' : 'text-kraft-ink',
          ticked !== null && 'cursor-pointer',
        )}
        title={problem}
      >
        {ticked !== null && (
          <Checkbox
            aria-label="勾選"
            checked={ticked}
            onClick={(e) => e.preventDefault()}
            onKeyDown={(e) => e.preventDefault()}
            tabIndex={-1}
          />
        )}
        {marker}
      </span>
      {invoiceColumns.map((c, col) => {
        switch (c) {
          case 'date':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'font-mono text-xs')}
                title={`${inv.number} · ${issuedText(inv)}`}
              >
                {text(c)}
              </span>
            )
          case 'brand': {
            // The brand, and the company after it, dim (ADR-215).
            const { brand, company } = brandParts(line)
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'gap-1.5')}
                title={
                  companyTitle(inv) +
                  (isBrandGuess(line)
                    ? '\n還沒有品牌：打上品牌，這家公司以後的發票都會用它'
                    : '')
                }
              >
                <span className="truncate">{brand}</span>
                {company && (
                  <span className="min-w-0 shrink-[999] truncate text-xs text-muted-foreground">
                    {company}
                  </span>
                )}
              </span>
            )
          }
          case 'itemsNote':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'justify-center')}
                title={
                  takesItemsNote(line)
                    ? itemsNoteOf(line)
                      ? '品項會寫進交易的備註'
                      : '交易的備註不變'
                    : undefined
                }
              >
                {takesItemsNote(line) && (
                  <Checkbox
                    aria-label="品項寫進備註"
                    checked={itemsNoteOf(line)}
                    onClick={(e) => e.preventDefault()}
                    onKeyDown={(e) => e.preventDefault()}
                    tabIndex={-1}
                  />
                )}
              </span>
            )
          case 'items':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'text-muted-foreground')}
                title={text(c)}
              >
                <span className="truncate">{text(c)}</span>
              </span>
            )
          case 'amount':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'justify-end gap-1')}
              >
                {inv.prize > 0 && (
                  <TrophyIcon
                    className="size-3.5 shrink-0 text-kraft-ink"
                    aria-label="中獎"
                  />
                )}
                <span className="amount">{text(c)}</span>
              </span>
            )
          case 'status':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, toneClass[statusTone(line)])}
              >
                <span className="truncate">{text(c)}</span>
              </span>
            )
          case 'transaction':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(
                  cell,
                  'gap-1',
                  suggestionOnly && 'text-muted-foreground',
                  problem && 'text-destructive',
                )}
              >
                <span className="truncate">{text(c)}</span>
                {link && line.on !== NEW && (
                  <Link
                    to="/b/$budgetId/accounts/$accountId"
                    params={{ budgetId, accountId: link.accountId }}
                    search={{ q: link.q }}
                    aria-label="開啟交易"
                    title="開啟交易"
                    className="ml-auto shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <ArrowUpRightIcon className="size-3.5" />
                  </Link>
                )}
              </span>
            )
          case 'split':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(
                  cell,
                  problem && line.on === NEW && 'text-destructive',
                )}
              >
                <span className="truncate">{text(c)}</span>
              </span>
            )
          case 'account':
          case 'category':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(
                  cell,
                  guess && 'text-muted-foreground/70',
                  // The transaction's own, shown only (ADR-230).
                  shownTransaction(line) &&
                    !(c === 'account' && confirmsPayment(line)) &&
                    'text-muted-foreground',
                  problem &&
                    (line.on === NEW || confirmsPayment(line)) &&
                    'text-destructive',
                )}
              >
                <span className="truncate">{text(c)}</span>
              </span>
            )
          default:
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'text-muted-foreground')}
              >
                <span className="truncate">{text(c)}</span>
              </span>
            )
        }
      })}
    </div>
  )
}
