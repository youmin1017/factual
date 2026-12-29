import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowRightLeftIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleIcon,
  LockIcon,
  SplitIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CommandLine } from '#/components/command-line'
import { Hints } from '#/components/hints'
import { StandardBar } from '#/components/standard-bar'
import { Checkbox } from '#/components/ui/checkbox'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '#/components/ui/context-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#/components/ui/tooltip'
import { api } from '#/lib/api'
import { errorCodeMessage } from '#/lib/apiError'
import {
  billingText,
  cardsPaid,
  deferPlan,
  isCardPayment,
  paidFrom,
  paymentDue,
  paymentRow,
} from '#/lib/card'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { gridLayout } from '#/lib/grid-layout'
import { formatAmount } from '#/lib/money'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import {
  adjustmentBlocked,
  adjustmentCategory,
  adjustmentRow,
  amountCellText,
  anchorOf,
  asAdjustment,
  beforeOpening,
  bufferRows,
  categoryMode,
  evalAmount,
  findCategory,
  fitPath,
  foreignAccount,
  formatDate,
  fullDate,
  installmentPeriod,
  invoiceNumbers,
  invoiceOf,
  isAdjustment,
  isBlankNew,
  isoDate,
  moveInDay,
  multiColumns,
  newRow,
  normalizeInvoice,
  openedDate,
  openedOn,
  openingRow,
  orderOnly,
  parseDate,
  parseTsv,
  problemColumn,
  problemMessages,
  putBack,
  rank,
  rankCell,
  rebase,
  rowKey,
  rowStatus,
  runningBalances,
  saveInput,
  columns as singleColumns,
  splittingProblem,
  syncRows,
  toTsv,
  validateRow,
  withSplits,
} from '#/lib/register'
import {
  onPaymentSide,
  payFrom,
  payingAccounts,
  paymentOf,
  waitingFor,
  waitingHint,
} from '#/lib/review'
import { nextOccurrences } from '#/lib/schedule-rule'
import {
  installmentBlocked,
  installmentPlan,
  installmentPreview,
  scheduleFromRow,
} from '#/lib/schedules'
import { textWidth } from '#/lib/text-width'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret, nextPick } from './cell-editor'
import { KeyHelp, registerKeys, registerStandard } from './key-help'
import { SplitEditor } from './split-editor'
import { useGridScroll } from './use-grid-scroll'
import { useKeyFeed } from './use-key-feed'
import { usePeek } from './use-peek'
import type { CardStatements } from '#/lib/card'
import type { GridLayout } from '#/lib/grid-layout'
import type { Key, Keymap } from '#/lib/keymap'
import type { Matcher } from '#/lib/query'
import type {
  Column,
  Context,
  Installment,
  Occurrence,
  PayeeRef,
  Row,
  RowProblem,
  RowStatus,
  SplitLine,
  Transaction,
} from '#/lib/register'
import type { Waiting } from '#/lib/review'
import type { ScheduleInput } from '#/lib/schedules'
import type { Suggestion } from './cell-editor'

// ---------- layout (ADR-045: fixed row height, one cursor overlay)

const ROW_HEIGHT = 32
/** How many 預定 rows are in view above the cursor when a register opens. */
const PLANNED_SHOWN = 3
// Room for the marker (or the scheduled icon) and the arrow, with a little
// space around them (ADR-227).
const GUTTER = 36
/** The width of the account picked on a transaction's detail line (ADR-167). */
const DETAIL_WIDTH = 220
/** The detail line's cells: the account, the instalments (ADR-171). */
const DETAIL_WIDTHS = [DETAIL_WIDTH, 120, 120]
/** Standard mode's gutter also holds the line's tick box. */
const STANDARD_GUTTER = 60
const widths: Record<Column, number> = {
  date: 76,
  account: 160,
  payee: 196,
  note: 220,
  category: 196,
  outflow: 104,
  inflow: 104,
  cleared: 52,
  invoice: 108,
}
const BALANCE = 96
/** A cell's padding on both sides (px-2). */
const CELL_PADDING = 16
const labels: Record<Column, string> = {
  date: '日期',
  account: '帳戶',
  payee: '收付款對象',
  note: '備註',
  category: '類別',
  outflow: '支出',
  inflow: '收入',
  cleared: '核對',
  invoice: '發票',
}

/** How the room wider than the columns need is shared out: the text columns. */
const stretch: Partial<Record<Column, number>> = {
  payee: 0.3,
  note: 0.4,
  category: 0.3,
}

/** How narrow a column may get before the register scrolls sideways. */
const narrowest: Partial<Record<Column, number>> = {
  date: 64,
  account: 100,
  payee: 128,
  note: 88,
  category: 116,
  outflow: 84,
  inflow: 84,
  cleared: 44,
  invoice: 92,
}

interface Layout extends GridLayout<Column> {
  columns: Array<Column>
}

/** Column positions for a register `room` pixels wide. */
const layoutOf = (
  columns: Array<Column>,
  room: number,
  gutter = GUTTER,
): Layout => ({
  columns,
  ...gridLayout({
    columns,
    widths,
    narrowest,
    stretch,
    gutter,
    trailing: BALANCE,
    room,
  }),
})

const textColumns = new Set<Column>([
  'date',
  'account',
  'payee',
  'note',
  'category',
  'outflow',
  'inflow',
  'invoice',
])
/** The cells a split's lines own: editing them opens the split editor. */
const splitColumns = new Set<Column>(['category', 'outflow', 'inflow'])
/** Normal-mode keys that change rows; held back while a split is open. */
const changingKeys = new Set<Key>([
  'i',
  'a',
  '<CR>',
  '<F2>',
  'c',
  's',
  'o',
  'O',
  'p',
  'P',
  'A',
  'x',
  'u',
  '<C-r>',
  '.',
  ':',
  'd',
  'y',
  '<C-s>',
  '<D-s>',
])
/** The category completion that turns the row into a split. */
const SPLIT = '\u0000split'

/** `visual` is Vim's linewise visual mode (`V`): whole rows are selected. */
type Mode = 'normal' | 'visual' | 'insert' | 'command'

interface Message {
  text: string
  tone: 'info' | 'error'
}

/** One repeatable change, for `.`, and how many rows it covered. */
interface Change {
  op: 'd' | 'x' | 'p' | 'P'
  lines: number
}

/** Rows `from` to `to` (inclusive), as visual mode selects them. */
interface Range {
  from: number
  to: number
}

/** What the register shows: one account, or a group of them (ADR-071). */
export interface RegisterView {
  /** Names the view's draft: an account id, or `all`, `on-budget`, `off-budget`. */
  key: string
  /** The accounts shown, in the order their rows of one transaction appear. */
  accounts: Array<string>
  /** Whether rows say whose they are (the account column). */
  multi: boolean
}

/** What a register is built from. */
export interface RegisterData {
  transactions: Array<Transaction>
  upcoming: Array<Occurrence>
}

interface Props {
  budgetId: string
  view: RegisterView
  ctx: Context
  transactions: Array<Transaction>
  /** Occurrences of schedules not yet posted: the 預定 rows (ADR-085). */
  upcoming: Array<Occurrence>
  payees: Array<PayeeRef>
  keymap: Keymap
  /** Fetches the view's transactions and 預定 rows again after a change. */
  reload: () => Promise<RegisterData>
  /** Leaves the register (`:q`). */
  onQuit: () => void
  /** A credit card's register: the card and its statements (ADR-088). */
  card?: { id: string; statements: CardStatements }
  /** Purchases split into instalments, by transaction (ADR-171). */
  installments?: Map<string, Installment>
  /**
   * Changed when something outside the grid changed the register (a loan's
   * terms or alignment, ADR-098): it reads the register again, keeping
   * unsaved changes.
   */
  stamp?: number
  /**
   * The filter in force (ADR-194): its query, read (null when it could not
   * be) or why not. Absent for every transaction.
   */
  filter?: { text: string; matcher: Matcher | null; error: string | null }
  /** Applies a filter query ('' clears it); an error message, or null. */
  onFilter?: (text: string) => string | null
  /** The page's filter field, which `/` goes to. */
  filterInput?: React.RefObject<HTMLInputElement | null>
}

// Version 3: rows carry their key and account (ADR-071). Older drafts are dropped.
const DRAFT_VERSION = 3

function draftKey(budgetId: string, view: string): string {
  return `factual:draft:${budgetId}:${view}`
}

function readDraft(key: string): Array<Row> {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw) as { version?: number; rows?: Array<Row> }
    return parsed.version === DRAFT_VERSION && Array.isArray(parsed.rows)
      ? parsed.rows
      : []
  } catch {
    return []
  }
}

function writeDraft(key: string, rows: Array<Row>): void {
  try {
    if (rows.length === 0) localStorage.removeItem(key)
    else
      localStorage.setItem(
        key,
        JSON.stringify({ version: DRAFT_VERSION, rows }),
      )
  } catch {
    // Storage may be full or blocked; drafts are a convenience (ADR-043).
  }
}

/**
 * 預定 rows and saved rows newest first, with unsaved drafts laid over them
 * (a draft of an edited 預定 row finds it by its id, ADR-085).
 */
function initialRows(
  data: RegisterData,
  accounts: Array<string>,
  drafts: Array<Row>,
): { rows: Array<Row>; conflicts: number } {
  const saved = bufferRows(data.transactions, data.upcoming, accounts)
  const byKey = new Map(saved.map((r, i) => [r.key, i]))
  const fresh: Array<Row> = []
  let conflicts = 0
  for (const draft of drafts) {
    const at = byKey.get(draft.key)
    // A new row is laid over its saved self once it has one (standard mode
    // saves as it goes, ADR-155, and the row may have changed meanwhile).
    if (!draft.base && at === undefined) {
      fresh.push(draft)
      continue
    }
    // Saved rows deleted elsewhere since the draft are dropped.
    if (at === undefined) continue
    const server = saved[at]
    if (
      draft.base &&
      JSON.stringify(server.base) !== JSON.stringify(draft.base)
    )
      conflicts++
    saved[at] = { ...draft, base: server.base }
  }
  return { rows: [...fresh, ...saved], conflicts }
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(registerKeys)

/**
 * Days are numbered from every transaction of the day (ADR-178), and a
 * filter hides some of them.
 */
const FILTERED_ORDER = '篩選時不能調整順序：先取消篩選（:nofilter）'

export function RegisterGrid({
  budgetId,
  view,
  ctx,
  transactions,
  upcoming,
  payees,
  keymap,
  reload,
  onQuit,
  card,
  installments: savedInstallments,

  stamp = 0,
  filter,
  onFilter,
  filterInput,
}: Props) {
  const key = draftKey(budgetId, view.key)
  /** The register's inner width: the text columns grow to fill it. */
  const [room, setRoom] = useState(0)
  /**
   * Standard mode (ADR-155): a click edits a cell, lines are ticked, a
   * context menu acts on them, and each change is saved once its cell closes.
   */
  const standard = useStandardMode()
  const layout = layoutOf(
    view.multi ? multiColumns : singleColumns,
    room,
    standard ? STANDARD_GUTTER : GUTTER,
  )
  const { columns } = layout
  const shown = new Set(view.accounts)
  /**
   * The filter's test (ADR-194): the rows of the transactions in it, rows
   * with unsaved changes and new rows are shown, and rows shown stay until
   * the filter changes, though an edit took them out of it.
   */
  const match = filter?.matcher && !filter.matcher.empty ? filter.matcher : null
  function visible(list: Array<Row>, before?: Array<Row>): Array<Row> {
    if (!match) return list
    const kept = new Set(before?.map((r) => r.id))
    return list.filter(
      (r) =>
        !r.base ||
        kept.has(r.id) ||
        rowStatus(r, ctx) !== 'clean' ||
        match.transaction(r.base),
    )
  }
  const [init] = useState(() => {
    const made = initialRows(
      { transactions, upcoming },
      view.accounts,
      readDraft(key),
    )
    return { ...made, rows: visible(made.rows) }
  })
  const [rows, setRows] = useState<Array<Row>>(init.rows)
  /** The row whose invoice numbers K shows in their popover (ADR-231). */
  const [peek, setPeek] = usePeek()
  // The register opens on its latest posted row, the 預定 ones above it.
  const [cursor, setCursor] = useState(() => ({
    row: openingRow(init.rows),
    col: 0,
  }))
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [pick, setPick] = useState(0)
  /** Whether a suggestion was chosen with the keys or the mouse. */
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(
    init.conflicts > 0
      ? {
          text: `已還原未儲存的草稿；其中 ${init.conflicts} 筆交易在別處被修改過，儲存會以草稿為準`,
          tone: 'error',
        }
      : init.rows.some((r) => rowStatus(r, ctx) !== 'clean')
        ? { text: '已還原上次未儲存的變更', tone: 'info' }
        : null,
  )
  /** Problems by transaction id: every row of the transaction shows them. */
  const [problems, setProblems] = useState<Map<string, RowProblem>>(new Map())
  const [saving, setSaving] = useState(false)
  /** The key of the row whose split editor is open. */
  const [splitting, setSplitting] = useState<string | null>(null)
  const [splitMode, setSplitMode] = useState<'normal' | 'insert'>('normal')
  /** Where visual mode started; the selection runs from it to the cursor. */
  const [anchor, setAnchor] = useState(0)
  /** Whether the cell editor changes every selected transaction (visual `c`). */
  const [bulk, setBulk] = useState(false)
  /** The key reference (`?`). */
  const [help, setHelp] = useState(false)
  /** The ticked transactions, by id (standard mode). */
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  /** Where a click opened the cell editor, for its caret. */
  const [caretPoint, setCaretPoint] = useState<{
    x: number
    y: number
  } | null>(null)
  /** Standard mode: the time of the last automatic save. */
  const [savedAt, setSavedAt] = useState<number | null>(null)
  /** Transactions whose details are open under their row (ADR-167), by row key. */
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  /** The row whose detail line the cursor is on, by key; null on the rows. */
  const [onDetail, setOnDetail] = useState<string | null>(null)
  /** The detail line's cell the cursor is on: 0 the account, 1 instalments (ADR-171). */
  const [detailCell, setDetailCell] = useState(0)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLElement>(null)
  const history = useRef<{ undo: Array<Array<Row>>; redo: Array<Array<Row>> }>({
    undo: [],
    redo: [],
  })
  const pending = useRef({ count: '', op: '' })
  /** The yanked transactions, one row each. */
  const yanked = useRef<Array<Row>>([])
  /** The transactions dd took out, which p puts back rather than copies. */
  const cut = useRef<Set<string>>(new Set())
  const lastChange = useRef<Change | null>(null)
  /** The last selection, for `gv`. */
  const lastVisual = useRef<{ anchor: number; row: number } | null>(null)
  /**
   * The row `o` just opened, and where the cursor was, until anything is
   * typed, picked or committed in it: Esc then takes the row back out.
   */
  const opened = useRef<{ key: string; from: typeof cursor } | null>(null)
  /** The transactions a command acts on: a selection's, or the ticked ones. */
  const commandKeys = useRef<Array<string> | null>(null)
  /** The transactions a bulk change (visual `c`, 修改欄位) goes into. */
  const bulkKeys = useRef<Array<string>>([])
  /** The row a Shift-click ticks from (standard mode). */
  const tickFrom = useRef(0)
  /** The changes the last automatic save tried, not tried again unchanged. */
  const tried = useRef('')
  /** The text the last copy put on the clipboard, to paste the rows themselves. */
  const copiedText = useRef('')
  /** The rows as last rendered, for a save that finishes later. */
  const latest = useRef<Array<Row>>([])

  const today = new Date()
  const statuses: Array<RowStatus> = rows.map((r) => rowStatus(r, ctx))
  // Unsaved transactions, not rows: a transfer is on two rows of one view.
  const dirty = new Set(
    rows.filter((_, i) => statuses[i] !== 'clean').map((r) => r.id),
  ).size
  const balances = runningBalances(rows, shown)
  const current = rows.at(cursor.row)
  /** Whether the cursor is on its row's detail line (ADR-167). */
  const atDetail =
    !!current && onDetail === current.key && expanded.has(current.key)
  // On the detail line the one cell is the row's account.
  const column: Column = atDetail ? 'account' : columns[cursor.col]
  /** Where each row starts among the lines shown, its details counted. */
  const lineOf: Array<number> = []
  const lineRows: Array<{ index: number; detail: boolean }> = []
  for (const [i, r] of rows.entries()) {
    lineOf.push(lineRows.length)
    lineRows.push({ index: i, detail: false })
    if (expanded.has(r.key)) lineRows.push({ index: i, detail: true })
  }
  /** The top of row `i`'s line, in pixels. */
  const topOf = (i: number) => (lineOf[i] ?? i) * ROW_HEIGHT
  /** The height of row `i` with its details. */
  const heightOf = (i: number) =>
    (rows[i] && expanded.has(rows[i].key) ? 2 : 1) * ROW_HEIGHT
  const cursorTop = topOf(cursor.row) + (atDetail ? ROW_HEIGHT : 0)
  /** Where a detail line's values start: under the payee; the second after the first. */
  const detailLeft = layout.lefts.payee
  const detailLefts = DETAIL_WIDTHS.reduce<Array<number>>(
    (lefts, _, i) => [
      ...lefts,
      i === 0 ? detailLeft : lefts[i - 1] + DETAIL_WIDTHS[i - 1] + 64,
    ],
    [],
  )

  /** The rule of a purchase's instalment schedule, if it was split (ADR-171). */
  const installmentOf = (row: Row): Installment | undefined => {
    const p = row.plan
    if (!p) return savedInstallments?.get(row.id)
    if ('remove' in p) return undefined
    // A plan waiting for :w (ADR-177), as it will be saved.
    const plan = installmentPlan(
      { ...row, amount: p.total },
      p.count,
      p.scheduleId,
      isoDate(today),
      p.rate,
      sinceOf(row),
    )
    if (typeof plan === 'string') return undefined
    return {
      scheduleId: p.scheduleId,
      rule: plan.input.source,
      total: p.total,
      count: p.count,
      each: plan.each,
      rate: p.rate,
      left: plan.left,
      start: plan.input.start,
    }
  }
  /** The account's opening balance date, before which periods are in it (ADR-175). */
  const sinceOf = (row: Row): string | null =>
    rows
      .filter((r) => r.accountId === row.accountId && r.base?.isOpening)
      .map((r) => r.date)
      .toSorted()
      .at(0) ?? null
  /** Why a row's instalments cannot be set: a period of a plan, or installmentBlocked. */
  const splitBlocked = (row: Row): string | null => {
    const p = installmentPeriod(row, plans)
    if (p && p.n > 1) return `這是分期的第 ${p.n} 期：在購買那筆的「期數」修改`
    return installmentBlocked(row)
  }
  /** Every plan known here, by purchase: as read, then as changed here. */
  const plans = new Map(savedInstallments)
  // Each account's opening day: rows before it are history (ADR-199).
  const openings = openedOn(rows)
  for (const row of rows) {
    if (!row.plan) continue
    const plan = installmentOf(row)
    if (plan) plans.set(row.id, plan)
    else plans.delete(row.id)
  }
  const splitRow = splitting ? rows.find((r) => r.key === splitting) : undefined
  const selection: Range | null =
    mode === 'visual' || (mode === 'insert' && bulk)
      ? {
          from: clamp(Math.min(anchor, cursor.row)),
          to: clamp(Math.max(anchor, cursor.row)),
        }
      : null

  // Status line and drafts follow the buffer.
  const shownMode = splitRow ? splitMode : mode
  useEffect(() => {
    setEditorStatus({ mode: shownMode, dirty, standard })
  }, [shownMode, dirty, standard])
  useEffect(() => () => setEditorStatus(null), [])
  useEffect(() => {
    writeDraft(
      key,
      rows.filter((_, i) => statuses[i] !== 'clean'),
    )
  }, [key, rows, statuses])

  latest.current = rows

  // Standard mode saves as it goes (ADR-155): a change is saved as soon as
  // no cell is being typed in (the transaction being typed in waits), and a
  // change made by a button, a key or the menu at once. The same changes
  // are not tried twice.
  useEffect(() => {
    if (!standard || saving || splitting || mode === 'command') return
    const except = mode === 'insert' ? (current?.id ?? null) : null
    const waiting = rows.filter(
      (r, i) => statuses[i] !== 'clean' && r.id !== except,
    )
    if (waiting.length === 0) return
    const signature = JSON.stringify(waiting)
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  const virtualizer = useVirtualizer({
    count: lineRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
    // Opened with the next few 預定 rows in view above the cursor's.
    initialOffset: () =>
      Math.max(0, openingRow(init.rows) - PLANNED_SHOWN) * ROW_HEIGHT,
  })

  const cursorLine = (lineOf[cursor.row] ?? cursor.row) + (atDetail ? 1 : 0)
  // The cursor's line (or its detail line) shown below the heads as every
  // grid shows it; the virtualizer only brings a line not rendered near,
  // and moves the view so that it does not take it back.
  const scroll = useGridScroll(scrollRef, {
    line: cursor.row,
    target: atDetail
      ? `[data-detail-of="${CSS.escape(current.key)}"]`
      : undefined,
    scrollTo: (top) => virtualizer.scrollToOffset(top),
    missing: () => virtualizer.scrollToIndex(cursorLine, { align: 'auto' }),
  })
  // Leaving the row leaves its detail line.
  const currentKey = current?.key
  useEffect(() => {
    if (onDetail !== null && onDetail !== currentKey) setOnDetail(null)
  }, [onDetail, currentKey])

  useEffect(() => {
    if (mode === 'normal' && !splitting && !help)
      gridRef.current?.focus({ preventScroll: true })
  }, [mode, splitting, help])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setRoom(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // ---------- buffer changes

  function change(next: Array<Row>) {
    history.current.undo.push(rows)
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    setRows(next)
  }

  /** Changes one row, and the transaction's other rows with it (ADR-071). */
  function updateRow(index: number, patch: Partial<Row>) {
    const row = rows[index]
    const next = { ...row, ...patch }
    if (JSON.stringify(next) === JSON.stringify(row)) return
    change(syncRows(rows.with(index, next), index, ctx, shown))
    if (problems.has(row.id)) {
      const rest = new Map(problems)
      rest.delete(row.id)
      setProblems(rest)
    }
  }

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(rows)
    // Standard mode saved as it went: the step is laid over what is saved.
    const back = standard ? rebase(prev, rows) : prev
    if (standard) say('已復原')
    setRows(back)
    setCursor((c) => ({ ...c, row: clamp(c.row, back.length) }))
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(rows)
    const forth = standard ? rebase(next, rows) : next
    if (standard) say('已重做')
    setRows(forth)
    setCursor((c) => ({ ...c, row: clamp(c.row, forth.length) }))
  }

  /** The Vim wording of a message, or the standard mode's (ADR-155). */
  function tell(vim: string, plain: string, tone: Message['tone'] = 'info') {
    say(standard ? plain : vim, tone)
  }

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text, tone })
  }

  function clamp(row: number, length = rows.length) {
    return Math.max(0, Math.min(row, length - 1))
  }

  function moveTo(row: number, col: number) {
    if (clamp(row) !== cursor.row) setOnDetail(null)
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, columns.length - 1)),
    })
  }

  // ---------- details under a row (ADR-167)

  /**
   * `za` (and the arrow in the gutter): shows or hides a transaction's
   * details under its row; `zo` shows them with the cursor on them, `zc`
   * hides them.
   */
  function toggleDetails(index: number, enter: boolean, open?: boolean) {
    const row = rows.at(index)
    if (!row) return
    const next = new Set(expanded)
    const show = open ?? !next.has(row.key)
    if (show) next.add(row.key)
    else next.delete(row.key)
    setExpanded(next)
    if (index === cursor.row) setOnDetail(show && enter ? row.key : null)
    if (show && enter) setDetailCell(0)
    if (show && enter)
      say(
        standard
          ? '帳戶在這一列底下：點一下換帳戶，存檔後這筆交易會移到那個帳戶'
          : '帳戶在這一列底下：i 換帳戶，:w 後這筆交易會移到那個帳戶；zc 收起',
      )
  }

  /** Down `n` lines, through open details. */
  function down(n: number) {
    let r = cursor.row
    let detail = atDetail
    for (let i = 0; i < n; i++) {
      const open = rows[r] && expanded.has(rows[r].key)
      if (!detail && open) detail = true
      else if (r < rows.length - 1) {
        r++
        detail = false
      }
    }
    setCursor((c) => ({ ...c, row: r }))
    setOnDetail(detail ? (rows[r]?.key ?? null) : null)
  }

  /** Up `n` lines, through open details. */
  function up(n: number) {
    let r = cursor.row
    let detail = atDetail
    for (let i = 0; i < n; i++) {
      if (detail) detail = false
      else if (r > 0) {
        r--
        detail = expanded.has(rows[r].key)
      }
    }
    setCursor((c) => ({ ...c, row: r }))
    setOnDetail(detail ? (rows[r]?.key ?? null) : null)
  }

  /** Edits the account on the detail line (the completion list has every open account). */
  function startDetailEdit(clear = false) {
    if (!current) return
    if (detailCell > 0) startInstallmentEdit(current, detailCell)
    else startDetailEditOf(current, clear)
  }

  /**
   * The 期數 (cell 1) and 年利率 (cell 2) cells of the detail line (ADR-172,
   * ADR-174): typed in place as any cell; Enter splits the purchase or makes
   * its plan again.
   */
  function startInstallmentEdit(row: Row, cell: number, clear = false) {
    const done = installmentOf(row)
    if (!done) {
      const blocked = splitBlocked(row)
      if (blocked) return say(blocked, 'error')
      if (cell === 2) return say('先在「期數」填要分幾期', 'error')
    }
    setEdit(
      clear || !done
        ? ''
        : cell === 1
          ? String(done.count ?? '')
          : done.rate
            ? String(done.rate)
            : '',
    )
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setMode('insert')
    const now =
      done?.count && done.total !== null
        ? `${installmentPreview(
            done.total,
            { count: String(done.count), rate: String(done.rate ?? '') },
            ctx.minorUnits,
          )}；`
        : ''
    say(
      now +
        (cell === 1
          ? done
            ? '改期數，Enter 預覽重算；清空或改成 1 就取消分期；:w 才儲存'
            : '要分幾期？打數字，Enter 預覽（年利率在右邊一格），:w 才儲存'
          : '年利率（%），Enter 重算；空白或 0 是零利率'),
    )
  }

  /** Takes what is typed in the 期數 or 年利率 cell; false to stay. */
  function commitInstallmentCell(): boolean {
    const row = current
    if (!row) return true
    const done = installmentOf(row)
    const text = edit
      .trim()
      .replace(/[期%]$/, '')
      .trim()
    setMode('normal')
    if (detailCell === 1) {
      // No periods, or one, is no plan.
      if (text === '' || text === '1') {
        if (done) void installment(0)
        return true
      }
      const n = Number(text)
      if (!Number.isInteger(n) || n < 2 || n > 120) {
        setMode('insert')
        say('期數是 2 到 120 的整數，例如 12', 'error')
        return false
      }
      void installment(n, done?.rate ?? 0)
      return true
    }
    const rate = text === '' ? 0 : Number(text)
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      setMode('insert')
      say('年利率是 0 到 100 的數字，例如 6', 'error')
      return false
    }
    if (!done?.count || rate === (done.rate ?? 0)) return true
    void installment(done.count, rate)
    return true
  }

  function startDetailEditOf(row: Row, clear = false) {
    const reason = editable(row, 'account')
    if (reason) return say(reason, 'error')
    if (row.planned) return say('預定的交易請到排程頁改帳戶', 'error')
    if (paymentOf(row, ctx)) return nameAccount(row, clear)
    setEdit(clear ? '' : accountName(row.accountId))
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setMode('insert')
  }

  function accountName(id: string | null): string {
    return id ? (ctx.accounts.get(id)?.name ?? '') : ''
  }

  // ---------- row commands

  /**
   * Opens a new transaction at `at`. `o` (`below`) goes on from the line it
   * is opened under, so it takes that line's date, as receipts of one day
   * are typed one after another; `O`, the menu and 新增交易 date it today.
   */
  function openRow(at: number) {
    const near = rows.at(cursor.row)
    // Friend, group and suspense accounts move only through shared
    // expenses (ADR-106): a new row is on one of the user's own accounts.
    const own = (id: string) => !ctx.accounts.get(id)?.splitting
    const accountId =
      (near && own(near.accountId) ? near.accountId : undefined) ??
      view.accounts.find((a) => own(a) && !ctx.accounts.get(a)?.closed)
    if (!accountId) {
      return view.accounts.some((a) => !own(a))
        ? say('朋友、群組和待確認付款帳戶只隨分帳變動：到分帳頁新增', 'error')
        : say('還沒有帳戶：先到「帳戶」新增一個', 'error')
    }
    // The cursor's date; today on the first line (ADR-226).
    const date = openedDate(near, at, isoDate(today))
    const row = newRow(crypto.randomUUID(), date, accountId)
    const index = Math.max(0, Math.min(at, rows.length))
    change(rows.toSpliced(index, 0, row))
    opened.current = { key: row.key, from: cursor }
    setEdit('')
    setBulk(false)
    setMode('insert')
    if (!view.multi) {
      setCursor({ row: index, col: columns.indexOf('payee') })
      setPick(0)
      setNavigated(false)
      return
    }
    // A register of several accounts asks whose the transaction is first,
    // offering the account of the row it was opened from.
    setCursor({ row: index, col: columns.indexOf('account') })
    const offered = rank(
      openAccounts(null, shown),
      '',
      (a) => a.name,
    ).findIndex((a) => a.id === accountId)
    setPick(Math.max(0, offered))
    setNavigated(offered >= 0)
    say('先選帳戶：Ctrl-n/Ctrl-p 或打字篩選，Tab 到收付款對象')
  }

  /**
   * Ctrl-c right after `o`, with nothing typed or picked and the row still
   * blank: the row goes, as if `o` had not been pressed (no undo step left).
   * Esc keeps it (ADR-149).
   */
  function dropOpened(): boolean {
    const o = opened.current
    opened.current = null
    if (!o || !current || current.key !== o.key || bulk) return false
    if (edit.trim() !== '' || current.base) return false
    if (
      current.payee ||
      current.transferTo ||
      current.note ||
      current.invoice ||
      current.categoryId ||
      current.amount !== 0 ||
      current.splits
    ) {
      return false
    }
    history.current.undo.pop()
    const next = rows.filter((r) => r.key !== o.key)
    setRows(next)
    setCursor({ row: clamp(o.from.row, next.length), col: o.from.col })
    setMode('normal')
    say('已取消新增')
    return true
  }

  /**
   * The keys of the transactions on rows `from` to `to`: the first row of
   * each (a transfer may be on two rows of one view).
   */
  function transactionKeys({ from, to }: Range): Array<string> {
    const seen = new Set<string>()
    return rows
      .slice(from, to + 1)
      .filter((r) => !seen.has(r.id) && Boolean(seen.add(r.id)))
      .map((r) => r.key)
  }

  function rowsOf(keys: Array<string>): Array<Row> {
    return rows.filter((r) => keys.includes(r.key))
  }

  /** The keys of the transactions with these ids: the first row of each. */
  function keysOfIds(ids: Set<string>): Array<string> {
    const seen = new Set<string>()
    return rows
      .filter(
        (r) => ids.has(r.id) && !seen.has(r.id) && Boolean(seen.add(r.id)),
      )
      .map((r) => r.key)
  }

  /**
   * What an action acts on in standard mode: the ticked transactions, or
   * the cursor's when none is ticked.
   */
  function targetKeys(): Array<string> {
    if (standard && ticked.size > 0) return keysOfIds(ticked)
    // Vim mode: the visual selection's transactions.
    if (!standard && selection) return transactionKeys(selection)
    return current ? [current.key] : []
  }

  /** The first row of these keys, or the cursor's. */
  function firstIndex(keys: Array<string>): number {
    const chosen = new Set(keys)
    const i = rows.findIndex((r) => chosen.has(r.key))
    return i < 0 ? cursor.row : i
  }

  /**
   * Changes rows by key as one undo step, each through `syncRows`, and
   * returns how many changed; `patchOf` returns null to leave a row alone.
   */
  function patchRows(
    keys: Array<string>,
    patchOf: (row: Row) => Partial<Row> | null,
  ): number {
    let next = rows
    const changed = new Set<string>()
    let refused: string | null = null
    for (const k of keys) {
      const i = next.findIndex((r) => r.key === k)
      if (i < 0) continue
      const patch = patchOf(next[i])
      if (!patch) continue
      const row = { ...next[i], ...patch }
      if (JSON.stringify(row) === JSON.stringify(next[i])) continue
      const problem = splittingProblem(row, ctx)
      if (problem) {
        refused ??= problem
        continue
      }
      next = syncRows(next.with(i, row), i, ctx, shown)
      changed.add(row.id)
    }
    if (changed.size === 0) {
      if (refused) say(refused, 'error')
      return 0
    }
    change(next)
    if ([...changed].some((id) => problems.has(id))) {
      const rest = new Map(problems)
      for (const id of changed) rest.delete(id)
      setProblems(rest)
    }
    return changed.size
  }

  /**
   * Alt-j / Alt-k: moves the transactions of `keys` `step` rows within
   * their day (ADR-178), every row of each together, as one undo step; the
   * cursor (and a visual selection) follow. :w saves the order.
   */
  function moveRows(keys: Array<string>, step: number) {
    if (match) return say(FILTERED_ORDER, 'error')
    const chosen = new Set(keys)
    const ids = new Set(rows.filter((r) => chosen.has(r.key)).map((r) => r.id))
    const all = new Set(rows.filter((r) => ids.has(r.id)).map((r) => r.key))
    const next = moveInDay(rows, all, step)
    if (typeof next === 'string') return say(next, 'error')
    if (next === rows) return
    change(next)
    const at = (row: number) => {
      const was = rows.at(row)?.key
      const i = next.findIndex((r) => r.key === was)
      return i >= 0 ? i : row
    }
    setCursor((c) => ({ ...c, row: at(c.row) }))
    if (mode === 'visual') setAnchor((a) => at(a))
    tell('已調整順序（:w 儲存）', '已調整順序')
  }

  /**
   * dd, or d on a selection: marks saved transactions deleted and drops
   * unsaved ones; every row of a transaction goes with it. As in Vim, what
   * is deleted is also yanked, so p puts it back elsewhere. When all of them
   * are marked already, the marks come off instead (and nothing is yanked).
   */
  function deleteRange(range: Range) {
    deleteRows(transactionKeys(range))
    lastChange.current = { op: 'd', lines: range.to - range.from + 1 }
  }

  /** Deletes the transactions of these rows, every row of each (dd, Delete). */
  function deleteRows(keys: Array<string>) {
    const chosen = new Set(keys)
    const ids = new Set(rows.filter((r) => chosen.has(r.key)).map((r) => r.id))
    const targets = rows.filter((r) => ids.has(r.id))
    if (targets.length === 0) return
    const from = firstIndex(keys)
    if (targets.some((t) => t.planned)) {
      return say('預定列不能刪除：用 :skip 略過這一期', 'error')
    }
    const kept = targets
      .map((t) => splittingProblem({ ...t, deleted: true }, ctx))
      .find(Boolean)
    if (kept) return say(kept, 'error')
    const restore = targets.every((t) => t.deleted)
    if (!restore) {
      yanked.current = rows
        .filter((r) => chosen.has(r.key))
        .map((r) => ({ ...r, deleted: false }))
      cut.current = ids
    }
    const next = rows.flatMap((r) => {
      if (!ids.has(r.id)) return [r]
      return r.base ? [{ ...r, deleted: !restore }] : []
    })
    change(next)
    setCursor((c) => ({ ...c, row: clamp(from, next.length) }))
    if (standard) {
      setTicked(new Set())
      return say(
        restore
          ? `已取消刪除 ${ids.size} 筆交易`
          : `已刪除 ${ids.size} 筆交易（Ctrl-Z 復原）`,
      )
    }
    if (ids.size === 1) return
    if (restore) return say(`已取消 ${ids.size} 筆交易的刪除標記`)
    const saved = new Set(targets.filter((t) => t.base).map((t) => t.id)).size
    const parts = [
      saved > 0 && `標記刪除 ${saved} 筆（:w 儲存後才會刪除）`,
      ids.size > saved && `移除 ${ids.size - saved} 筆未儲存的`,
    ].filter(Boolean)
    say(`已${parts.join('、')}，u 可以復原，p 可以貼上`)
  }

  /** yy, or y on a selection: copies the transactions for p. */
  function yank(range: Range) {
    if (copyRows(transactionKeys(range)) > 0)
      setCursor((c) => ({ ...c, row: range.from }))
  }

  /** Copies the transactions of these rows for pasting; returns how many. */
  function copyRows(keys: Array<string>): number {
    const chosen = new Set(keys)
    if (chosen.size === 0) return 0
    yanked.current = rows.filter((r) => chosen.has(r.key))
    cut.current = new Set()
    tell(
      `已複製 ${chosen.size} 筆交易（p 貼上）`,
      `已複製 ${chosen.size} 筆交易（Ctrl-V 貼上，也可以貼到試算表）`,
    )
    return chosen.size
  }

  /**
   * Standard mode's copy (ADR-155): the rows as tab-separated text with a
   * header, as a spreadsheet pastes them; the rows themselves are kept for
   * a paste here.
   */
  function copyToClipboard(keys: Array<string>) {
    if (copyRows(keys) === 0) return
    const chosen = new Set(keys)
    const cols = columns.filter((c) => c !== 'cleared')
    const text = toTsv([
      cols.map((c) => labels[c]),
      ...rows
        .filter((r) => chosen.has(r.key))
        .map((r) =>
          cols.map((c) =>
            c === 'date'
              ? r.date
              : c === 'category' && r.splits
                ? ''
                : cellText(r, c),
          ),
        ),
    ])
    copiedText.current = text
    navigator.clipboard.writeText(text).catch(() => {
      // Kept for a paste here; the system clipboard may be blocked.
    })
  }

  /**
   * Standard mode's paste: the rows copied here, or the rows of a
   * spreadsheet (tab-separated, its columns found by a header row with the
   * grid's labels, else in the grid's order) as new transactions, each
   * value read as typing it in its cell would. Nothing is added while any
   * value cannot be read.
   */
  function pasteText(text: string) {
    if (text === copiedText.current && yanked.current.length > 0) {
      return paste(true)
    }
    const lines = parseTsv(text)
    if (lines.length === 0) return say('剪貼簿裡沒有可以貼上的內容')
    const byLabel = new Map(
      (Object.keys(labels) as Array<Column>).map((c) => [labels[c], c]),
    )
    const header = lines[0].some((cell) => byLabel.has(cell.trim()))
    const order = header
      ? lines[0].map((cell) => byLabel.get(cell.trim()) ?? null)
      : columns.filter((c) => c !== 'cleared')
    // The account first (it decides what the category may be), then the rest.
    const firstOf = (c: Column) => (c === 'account' ? 0 : c === 'payee' ? 1 : 2)
    const near = rows.at(cursor.row)
    const own = (id: string) => !ctx.accounts.get(id)?.splitting
    const accountId =
      (near && own(near.accountId) ? near.accountId : undefined) ??
      view.accounts.find((a) => own(a) && !ctx.accounts.get(a)?.closed)
    if (!accountId) return say('這裡不能新增交易', 'error')
    const made: Array<Row> = []
    const body = header ? lines.slice(1) : lines
    for (const [n, cells] of body.entries()) {
      let row = newRow(
        crypto.randomUUID(),
        near?.date ?? isoDate(today),
        accountId,
      )
      const pairs = cells
        .map((value, i) => ({ col: order[i] ?? null, value: value.trim() }))
        .filter(
          (p): p is { col: Column; value: string } =>
            p.col !== null && p.col !== 'cleared' && p.value !== '',
        )
        .sort((a, b) => firstOf(a.col) - firstOf(b.col))
      for (const { col, value } of pairs) {
        const patch = patchFor(row, col, value)
        if (typeof patch === 'string') {
          return say(
            `第 ${n + 1} 筆的${labels[col]}「${value}」：${patch}；沒有貼上任何交易`,
            'error',
          )
        }
        row = { ...row, ...patch }
      }
      made.push(row)
    }
    if (made.length === 0) return say('剪貼簿裡沒有可以貼上的交易')
    const index = rows.length === 0 ? 0 : cursor.row + 1
    let next = rows.toSpliced(index, 0, ...made)
    for (const row of made) {
      next = syncRows(
        next,
        next.findIndex((r) => r.key === row.key),
        ctx,
        shown,
      )
    }
    change(next)
    setCursor((c) => ({ ...c, row: index }))
    tell(
      `已貼上 ${made.length} 筆交易（:w 儲存，u 復原）`,
      `已貼上 ${made.length} 筆交易（Ctrl-Z 復原）`,
    )
  }

  /** A copy of each transaction right under the last of them (standard mode). */
  function duplicateRows(keys: Array<string>) {
    const chosen = new Set(keys)
    const sources = rows.filter((r) => chosen.has(r.key))
    const usable = sources.filter(
      (s) => !s.locked && !s.planned && !splittingProblem(copyOf(s), ctx),
    )
    if (usable.length === 0) {
      return say('期初餘額、預定和分帳的交易不能複製成新的一筆', 'error')
    }
    const copies = usable.map(copyOf)
    const last = rows.findLastIndex((r) => chosen.has(r.key))
    let next = rows.toSpliced(last + 1, 0, ...copies)
    for (const copy of copies) {
      next = syncRows(
        next,
        next.findIndex((r) => r.key === copy.key),
        ctx,
        shown,
      )
    }
    change(next)
    setCursor((c) => ({ ...c, row: last + 1 }))
    setTicked(new Set())
    tell(
      `已複製成 ${copies.length} 筆新的交易（:w 儲存，u 復原）`,
      `已複製成 ${copies.length} 筆新的交易（Ctrl-Z 復原）`,
    )
  }

  /** A new, unsaved transaction like `source`. */
  function copyOf(source: Row): Row {
    const id = crypto.randomUUID()
    return {
      ...source,
      key: rowKey(id, source.accountId),
      id,
      base: null,
      deleted: false,
      planned: null,
      cleared: 'uncleared',
      // A number is on one transaction (ADR-209); a copy has none.
      invoice: '',
      splits:
        source.splits?.map((l) => ({
          ...l,
          id: crypto.randomUUID(),
          counterCleared: 'uncleared',
        })) ?? null,
    }
  }

  function paste(after: boolean) {
    const sources = yanked.current
    if (sources.length === 0) {
      return tell(
        '還沒有複製任何交易（yy，或 V 選取後按 y）',
        '還沒有複製任何交易',
      )
    }
    // What dd took out and is still out goes back itself, so ddp and ddkP
    // move a transaction (ADR-178); p again copies it.
    const back = sources.filter(
      (s) =>
        cut.current.has(s.id) && rows.every((r) => r.id !== s.id || r.deleted),
    )
    if (back.length > 0) {
      if (match) return say(FILTERED_ORDER, 'error')
      const put = putBack(rows, back, cursor.row, after, ctx, shown)
      change(put.rows)
      setCursor((c) => ({ ...c, row: put.at }))
      lastChange.current = { op: after ? 'p' : 'P', lines: 1 }
      // Put among another day's rows, it still goes back to its own.
      const date = back[0].date
      const around = [put.at - 1, put.at + back.length]
        .filter((i) => i >= 0 && i < put.rows.length)
        .map((i) => put.rows[i])
      const elsewhere =
        around.length > 0 && around.every((r) => r.date !== date)
      return tell(
        elsewhere
          ? `已放回 ${back.length} 筆；日期還是 ${formatDate(date)}，:w 後會回到那一天（換天請改日期）`
          : `已放回 ${back.length} 筆（:w 儲存順序）`,
        `已放回 ${back.length} 筆`,
      )
    }
    // A copy of a shared expense's transaction would be a new one on a
    // friend's account, which only splitting writes (ADR-106).
    const usable = sources.filter(
      (s) => !s.locked && !splittingProblem(copyOf(s), ctx),
    )
    if (usable.length === 0) {
      return say(
        sources[0].locked === 'opening'
          ? '期初餘額和餘額調整不能貼上'
          : sources[0].locked === 'foreign'
            ? '這筆拆分交易要在另一個帳戶複製'
            : '分帳的交易不能貼上：到分帳頁新增',
        'error',
      )
    }
    const copies = usable.map(copyOf)
    const index = rows.length === 0 ? 0 : cursor.row + (after ? 1 : 0)
    let next = rows.toSpliced(index, 0, ...copies)
    for (const copy of copies) {
      const i = next.findIndex((r) => r.key === copy.key)
      next = syncRows(next, i, ctx, shown)
    }
    change(next)
    setCursor((c) => ({ ...c, row: index }))
    lastChange.current = { op: after ? 'p' : 'P', lines: 1 }
    const skipped = sources.length - usable.length
    if (skipped > 0) {
      say(
        `已貼上 ${copies.length} 筆；略過 ${skipped} 筆期初餘額、分帳或在別的帳戶拆分的交易`,
      )
    } else if (copies.length > 1) {
      say(`已貼上 ${copies.length} 筆交易`)
    }
  }

  /**
   * x, or x on a selection: marks the rows cleared, or uncleared when all of
   * them are. Reconciled and deleted rows are left alone.
   */
  function toggleCleared(range: Range) {
    toggleClearedRows(transactionKeys(range))
    lastChange.current = { op: 'x', lines: range.to - range.from + 1 }
  }

  /** Clears these transactions, or unclears them when all are cleared. */
  function toggleClearedRows(keys: Array<string>) {
    const chosen = new Set(keys)
    const targets = rows.filter((r) => chosen.has(r.key))
    if (targets.length === 0) return
    const from = firstIndex(keys)
    const open = targets.filter((r) => !r.deleted && r.cleared !== 'reconciled')
    if (open.length === 0) {
      return say(
        targets.every((r) => r.deleted)
          ? standard
            ? '這一列已刪除，按 Ctrl-Z 復原'
            : '這一列已標記刪除，按 u 復原或 dd 取消'
          : '已對帳的交易不能取消核對',
        'error',
      )
    }
    const cleared = open.every((r) => r.cleared === 'cleared')
      ? 'uncleared'
      : 'cleared'
    patchRows(
      open.map((r) => r.key),
      () => ({ cleared }),
    )
    // As after any change to a selection, the cursor goes to its top.
    setCursor((c) => ({ ...c, row: from }))
    const skipped = targets.length - open.length
    if (skipped > 0) say(`已略過 ${skipped} 列已對帳或已標記刪除的交易`)
  }

  function repeat() {
    const last = lastChange.current
    if (!last) return say('沒有可以重複的動作')
    const range = { from: cursor.row, to: cursor.row + last.lines - 1 }
    switch (last.op) {
      case 'd':
        return deleteRange(range)
      case 'x':
        return toggleCleared(range)
      case 'p':
        return paste(true)
      case 'P':
        return paste(false)
    }
  }

  // ---------- visual mode (linewise, like Vim's V)

  function startVisual(from: number, to: number) {
    if (rows.length === 0) return say('沒有交易，按 o 新增一筆')
    setAnchor(clamp(from))
    setCursor((c) => ({ ...c, row: clamp(to) }))
    setMessage(null)
    setMode('visual')
  }

  function endVisual() {
    lastVisual.current = { anchor, row: cursor.row }
    bulkKeys.current = []
    setBulk(false)
    setMode('normal')
  }

  /**
   * c on a selection: one cell editor whose text goes into this column of
   * every selected transaction (on the cleared column it toggles them).
   */
  function changeSelection(range: Range) {
    if (column === 'cleared') {
      endVisual()
      return toggleCleared(range)
    }
    startBulk(transactionKeys(range), column)
  }

  /**
   * One cell editor whose text goes into column `col` of these
   * transactions (visual `c`, standard mode's 修改欄位).
   */
  function startBulk(keys: Array<string>, col: Column) {
    const usable = keys.filter((k) => {
      const row = rows.find((r) => r.key === k)
      return row && bulkEditable(row, col)
    })
    if (usable.length === 0) {
      return say(`選取的交易都不能修改${labels[col]}`, 'error')
    }
    bulkKeys.current = usable
    const skipped = keys.length - usable.length
    // Visual mode's selection runs to the cursor: it stays where it is.
    if (standard || col !== columns[cursor.col]) {
      setCursor({ row: firstIndex(usable), col: columns.indexOf(col) })
    }
    setCaretPoint(null)
    setEdit('')
    setPick(0)
    setNavigated(false)
    setBulk(true)
    setMode('insert')
    say(
      `輸入的${labels[col]}會套用到 ${usable.length} 筆交易${
        skipped > 0 ? `（略過 ${skipped} 筆不能改的）` : ''
      }；Enter 套用，${standard ? 'Esc 取消' : '沒輸入就按 Esc 取消'}`,
    )
  }

  function bulkEditable(row: Row, col: Column): boolean {
    return !editable(row, col) && !(row.splits && splitColumns.has(col))
  }

  /** Puts `text` into the selected transactions; false keeps editing. */
  function commitBulk(text: string, cancelIfEmpty: boolean): boolean {
    const keys = bulkKeys.current
    if (keys.length === 0) return true
    if (cancelIfEmpty && text.trim() === '') {
      endVisual()
      say('沒有輸入，未修改任何交易')
      return true
    }
    let error = ''
    let skipped = 0
    const changed = patchRows(keys, (row) => {
      if (!bulkEditable(row, column)) {
        skipped++
        return null
      }
      const patch = patchFor(row, column, text)
      if (typeof patch === 'string') {
        error ||= patch
        skipped++
        return null
      }
      return patch
    })
    // The same mistake on every row (a date it cannot read): keep editing.
    if (error && changed === 0) {
      say(error, 'error')
      return false
    }
    if (!standard) lastVisual.current = { anchor, row: cursor.row }
    bulkKeys.current = []
    setBulk(false)
    setCursor((c) => ({ ...c, row: firstIndex(keys) }))
    say(
      `已修改 ${changed} 筆交易的${labels[column]}${
        skipped > 0 ? `，略過 ${skipped} 筆` : ''
      }${error ? `（${error}）` : ''}${changed > 0 ? (standard ? '（Ctrl-Z 復原）' : '（u 可以復原）') : ''}`,
      error ? 'error' : 'info',
    )
    return true
  }

  // ---------- splits (ADR-068)

  function openSplit(index: number) {
    const row = rows.at(index)
    if (!row) return say('沒有交易，按 o 新增一筆')
    if (row.deleted)
      return say('這一列已標記刪除，按 u 復原或 dd 取消', 'error')
    if (row.locked === 'opening')
      return say('期初餘額和餘額調整不能拆分', 'error')
    if (row.locked === 'foreign') return say(foreignMessage(row), 'error')
    setMode('normal')
    setMessage(null)
    setSplitMode('normal')
    setSplitting(row.key)
  }

  function closeSplit(lines: Array<SplitLine>, then: Array<Key>) {
    const index = rows.findIndex((r) => r.key === splitting)
    // A shared expense's split keeps its amounts and accounts (ADR-106):
    // the split stays open to put them back (or u).
    const refused =
      index >= 0 && splittingProblem(withSplits(rows[index], lines), ctx)
    if (refused) return say(refused, 'error')
    setSplitting(null)
    if (index >= 0) {
      const before = rows[index]
      const next = withSplits(before, lines)
      updateRow(index, next)
      if (JSON.stringify(next) !== JSON.stringify(before)) {
        const undoKey = standard ? 'Ctrl-Z' : 'u'
        say(
          next.splits
            ? `已拆分成 ${next.splits.length} 行（${undoKey} 可以復原）`
            : `已改回單一類別（${undoKey} 可以復原）`,
        )
      }
    }
    if (standard) {
      gridRef.current?.focus({ preventScroll: true })
    }
    feed.push(then)
  }

  function foreignMessage(row: Row): string {
    const name = accountName(foreignAccount(row))
    return `這筆拆分交易是從「${name}」記的，類別和金額要在那個帳戶的明細修改`
  }

  // ---------- cell editing

  function editable(row: Row, col: Column): string | null {
    if (row.deleted) return '這一列已標記刪除，按 u 復原或 dd 取消'
    if (row.base?.sharedExpenseId) {
      if (col === 'date' || col === 'outflow' || col === 'inflow') {
        return '分帳產生的交易：日期和金額請到分帳頁修改'
      }
      // Only what the user paid is theirs to say the account of (ADR-239).
      if (col === 'account') {
        return paymentOf(row, ctx) ? null : '分帳產生的交易：帳戶請到分帳頁修改'
      }
    } else if (row.base) {
      const kept = splittingProblem(row, ctx)
      if (kept) return kept
    }
    if (
      row.locked === 'foreign' &&
      (splitColumns.has(col) || col === 'account')
    ) {
      return foreignMessage(row)
    }
    if (col === 'account' && row.locked === 'opening') {
      return '期初餘額和餘額調整不能換帳戶'
    }
    if (col === 'invoice' && (row.base?.isOpening || row.anchor)) {
      return '期初餘額和餘額調整沒有發票'
    }
    if (col === 'category') {
      const m = categoryMode(row, ctx)
      if (m === 'locked') return '期初餘額和餘額調整的類別不能修改'
      if (m === 'none') return '這筆交易不需要類別'
    }
    return null
  }

  function cellText(row: Row, col: Column): string {
    switch (col) {
      case 'date':
        return formatDate(row.date)
      case 'account': {
        // On what waits for its account: the one named, none yet.
        const payment = paymentOf(row, ctx)
        return accountName(payment ? payment.accountId : row.accountId)
      }
      case 'payee':
        return row.transferTo ? `@${accountName(row.transferTo)}` : row.payee
      case 'note':
        return row.note
      case 'category':
        return row.categoryId
          ? (ctx.categories.get(row.categoryId)?.path ?? '')
          : ''
      case 'outflow':
      case 'inflow':
        // A split purchase's amount is typed as its total (ADR-176).
        return amountCellText(
          installmentOf(row)?.total ?? row.amount,
          col,
          ctx.minorUnits,
        )
      case 'cleared':
        return ''
      case 'invoice':
        return invoiceOf(row) ?? ''
    }
  }

  function startInsertAt(index: number, colIndex: number, clear = false) {
    const row = rows.at(index)
    const col = columns[colIndex]
    if (!row) return say('沒有交易，按 o 新增一筆')
    if (col === 'cleared') return toggleCleared({ from: index, to: index })
    if (row.splits && splitColumns.has(col) && !row.deleted) {
      return openSplit(index)
    }
    const reason = editable(row, col)
    if (reason) return say(reason, 'error')
    if (col === 'account' && paymentOf(row, ctx)) return nameAccount(row, clear)
    setEdit(clear ? '' : cellText(row, col))
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setMode('insert')
  }

  /**
   * Asks which account what the user paid was from (ADR-239): in the cell
   * of the payment's own line where accounts are a column, else on the
   * detail line under the transaction.
   */
  function nameAccount(row: Row, clear = false) {
    const payment = paymentOf(row, ctx)
    if (!payment) return
    const col = columns.indexOf('account')
    const line = rows.findIndex((r) => r.id === row.id && onPaymentSide(r, ctx))
    if (col >= 0 && line >= 0) {
      setCursor({ row: line, col })
      setOnDetail(null)
    } else {
      const index = rows.findIndex((r) => r.key === row.key)
      setCursor((c) => ({ ...c, row: index }))
      setExpanded((m) => new Set(m).add(row.key))
      setOnDetail(row.key)
      setDetailCell(0)
    }
    setCaretPoint(null)
    setEdit(clear ? '' : accountName(payment.accountId))
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setMode('insert')
    say(
      `${payment.amount < 0 ? '你付的' : '你收到的'} ${formatAmount(Math.abs(payment.amount), ctx.minorUnits)} 是哪個帳戶？打名稱或用 ↓ 選，Enter 採用${standard ? '就確認' : '，:w 儲存並確認'}`,
    )
  }

  /** Open accounts a row can be on, or transfer to. */
  function openAccounts(except: string | null, among?: Set<string>) {
    return [...ctx.accounts.values()].filter(
      (a) => a.id !== except && !a.closed && (!among || among.has(a.id)),
    )
  }

  function suggestions(): Array<Suggestion> {
    if (mode !== 'insert' || !current || (atDetail && detailCell > 0)) return []
    // The cell's own text, while nothing has been typed over it: every
    // option is offered, that one first.
    const own = bulk ? null : cellText(current, column)
    if (column === 'account') {
      const accounts = (
        paymentOf(current, ctx)
          ? payingAccounts(ctx)
          : openAccounts(null, atDetail ? undefined : shown)
      ).map((a) => ({
        value: a.name,
        label: a.name,
        hint: a.onBudget ? '預算內' : '預算外',
      }))
      return rankCell(accounts, edit, own, (a) => a.value)
    }
    if (column === 'payee') {
      const transfers = openAccounts(current.accountId).map((a) => ({
        value: `@${a.name}`,
        label: `@${a.name}`,
        hint: '轉帳',
      }))
      if (edit.startsWith('@')) return rank(transfers, edit, (s) => s.value)
      const named = payees.map((p) => ({
        value: p.name,
        label: p.name,
        hint: p.lastCategoryId
          ? ctx.categories.get(p.lastCategoryId)?.path
          : undefined,
      }))
      // Offered as soon as the cell is edited, the most used first.
      return rankCell([...named, ...transfers], edit, own, (s) => s.value)
    }
    if (column === 'category') {
      // 餘額調整 makes the row a balance adjustment (ADR-200), offered
      // where it can be one; the other system categories are not picked.
      const adjustment = adjustmentCategory(ctx)
      const usable = [...ctx.categories.values()].filter(
        (c) =>
          (!c.isSystem && !c.archived) ||
          (c.id === adjustment?.id && !adjustmentBlocked(current, ctx)),
      )
      const found: Array<Suggestion> = rankCell(
        usable,
        edit,
        own,
        (c) => c.path,
      ).map((c) => ({
        value: c.path,
        label: c.path,
        hint:
          c.id === adjustment?.id
            ? '固定這天結束時的餘額'
            : c.kind === 'income'
              ? '收入'
              : undefined,
      }))
      // Splitting is offered last, and first when asked for by name.
      const split: Suggestion = {
        value: SPLIT,
        label: '拆分成多個類別…',
        hint: ':sp',
      }
      // Several transactions are not split at once.
      if (bulk) return found
      const q = edit.trim().toLowerCase()
      const asked =
        (q.length >= 2 || q === '拆') &&
        ['拆分', 'split'].some((word) => word.startsWith(q))
      if (!edit) return [...found, split]
      return asked ? [split, ...found] : found
    }
    return []
  }

  /**
   * What typing `text` into a cell changes on a row, or why it cannot
   * (a message to show).
   */
  function patchFor(
    row: Row,
    col: Column,
    text: string,
  ): Partial<Row> | string {
    const value = text.trim()
    const patch: Partial<Row> = {}
    switch (col) {
      case 'date': {
        const date = parseDate(value, today, row.date)
        if (!date)
          return '看不懂這個日期：可以輸入 t、-1、5、11/5 或 2026-11-05'
        patch.date = date
        // On another day it comes after that day's ordered ones (ADR-178).
        if (date !== row.date) patch.dayOrder = null
        break
      }
      case 'account': {
        if (paymentOf(row, ctx)) {
          // Left without one, it goes on waiting.
          if (value === '') break
          const from = payingAccounts(ctx).find((a) => a.name === value)
          if (!from) return `找不到預算內的帳戶「${value}」`
          Object.assign(patch, payFrom(row, from.id, ctx))
          break
        }
        const account = openAccounts(null, atDetail ? undefined : shown).find(
          (a) => a.name === value,
        )
        if (!account) return `找不到帳戶「${value}」`
        if (
          account.id === row.transferTo ||
          row.splits?.some((l) => l.transferTo === account.id)
        ) {
          return '不能轉帳給同一個帳戶'
        }
        patch.accountId = account.id
        const next = { ...row, ...patch }
        if (categoryMode(next, ctx) === 'none') patch.categoryId = null
        break
      }
      case 'payee': {
        if (value.startsWith('@')) {
          if (row.splits) return '拆分交易的轉帳要寫在拆分行裡（:sp）'
          const name = value.slice(1).trim()
          const account = [...ctx.accounts.values()].find(
            (a) => a.name === name,
          )
          if (!account) return `找不到帳戶「${name}」`
          if (account.id === row.accountId) return '不能轉帳給同一個帳戶'
          patch.transferTo = account.id
          // The same transfer keeps its payee (who paid back, ADR-162).
          if (account.id !== row.transferTo) patch.payee = ''
        } else {
          patch.transferTo = null
          patch.payee = value
          // A known payee fills in the category it was last used with.
          const known = payees.find((p) => p.name === value)
          if (known?.lastCategoryId && !row.categoryId && !row.splits) {
            patch.categoryId = known.lastCategoryId
          }
        }
        // A category that no longer applies is dropped.
        const next = { ...row, ...patch }
        if (categoryMode(next, ctx) === 'none') patch.categoryId = null
        break
      }
      case 'note':
        patch.note = value
        break
      case 'invoice': {
        const number = normalizeInvoice(value)
        if (number === null)
          return '發票號碼是兩個英文字母加八個數字，例如 XY12345678；幾張就用空白分開'
        patch.invoice = number
        break
      }
      case 'category': {
        if (!value) {
          patch.categoryId = null
          break
        }
        const adjustment = adjustmentCategory(ctx)
        if (
          adjustment &&
          (value === adjustment.path || value === adjustment.name)
        ) {
          // The balance it keeps is read from every row of the account.
          if (match) return '篩選時不能改成餘額調整：先取消篩選（:nofilter）'
          const made = asAdjustment(row, rows, ctx)
          if (typeof made === 'string') return made
          return {
            payee: made.payee,
            categoryId: made.categoryId,
            cleared: made.cleared,
            locked: made.locked,
            anchor: made.anchor,
          }
        }
        const found = findCategory(value, ctx.categories.values())
        if (!found) return `找不到類別「${value}」：請從清單選，或輸入完整路徑`
        patch.categoryId = found.id
        break
      }
      case 'outflow':
      case 'inflow': {
        const amount = evalAmount(value, ctx.minorUnits)
        if (amount === null)
          return '金額格式不對：可以輸入 1280、1,280 或 120*3'
        if (amount !== 0) {
          patch.amount = col === 'outflow' ? -amount : amount
        } else if (
          (col === 'outflow' && row.amount < 0) ||
          (col === 'inflow' && row.amount > 0)
        ) {
          patch.amount = 0
        }
        break
      }
      case 'cleared':
        break
    }
    return patch
  }

  /**
   * Applies the cell editor's text and returns the row as it now is, or null
   * (with a message) when the text is not valid. Under visual `c` the text
   * goes into every selected transaction.
   */
  function commitCell(text: string, cancelIfEmpty = false): Row | null {
    if (!current) return null
    if (bulk) return commitBulk(text, cancelIfEmpty) ? current : null
    opened.current = null
    const patch = patchFor(current, column, text)
    if (typeof patch === 'string') {
      say(patch, 'error')
      return null
    }
    const refused = splittingProblem({ ...current, ...patch }, ctx)
    if (refused) {
      say(refused, 'error')
      return null
    }
    // A split purchase's amount is its total: the plan is made again from
    // it, the row becoming its new first period (ADR-176).
    const plan = installmentOf(current)
    if (
      plan?.count &&
      plan.total !== null &&
      patch.amount !== undefined &&
      patch.amount !== plan.total
    ) {
      if (patch.amount >= 0) {
        say('分期的交易只能是支出：先把期數改成 1 取消分期', 'error')
        return null
      }
      installment(plan.count, plan.rate ?? 0, patch.amount)
      return current
    }
    updateRow(cursor.row, patch)
    setMessage(null)
    return { ...current, ...patch }
  }

  /**
   * The text a cell is left with: what was typed, unless a suggestion was
   * chosen or what was typed does not name anything while a suggestion does.
   * A new payee name is never replaced by an existing one unasked.
   */
  function chosenText(): string {
    const options = suggestions()
    if (options.length === 0) return edit
    const highlighted = options[Math.min(pick, options.length - 1)].value
    // Picked with Ctrl-n/Ctrl-p or the arrows, even before anything is typed.
    if (navigated) return highlighted
    // A row needs an account, though what was paid is never guessed; for
    // the other cells nothing typed clears them.
    if (edit === '') {
      const waits = !!current && !!paymentOf(current, ctx)
      return column === 'account' && !waits ? highlighted : edit
    }
    if (column === 'category') {
      return findCategory(edit, ctx.categories.values()) ? edit : highlighted
    }
    if (column === 'account') {
      return options.some((o) => o.value === edit.trim()) ? edit : highlighted
    }
    if (column === 'payee' && edit.startsWith('@')) {
      const name = edit.slice(1).trim()
      return [...ctx.accounts.values()].some((a) => a.name === name)
        ? edit
        : highlighted
    }
    return edit
  }

  /** The suggestion Enter would take, or -1 when it keeps the typed text. */
  function takenIndex(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    const text = chosenText()
    // A category named by part of its path (外食) is the option of its path.
    const value =
      column === 'category'
        ? (findCategory(text, ctx.categories.values())?.path ?? text)
        : text
    return options.findIndex((o) => o.value === value)
  }

  /** Leaves the cell: stays on it, or (Tab) moves to the next text cell. */
  function finishCell(move: 'stay' | 'next' | 'prev'): boolean {
    const text = chosenText()
    if (text === SPLIT) {
      openSplit(cursor.row)
      return false
    }
    const row = commitCell(text)
    if (!row) return false
    // A change to several transactions ends where it started; the detail
    // line has one cell.
    if (move === 'stay' || bulk || atDetail) {
      setMode('normal')
      return true
    }
    // Tab walks the editable text cells of the row; past the last it stops.
    let col = cursor.col
    for (;;) {
      col += move === 'next' ? 1 : -1
      if (col < 0 || col >= columns.length) {
        setMode('normal')
        return true
      }
      const c = columns[col]
      if (textColumns.has(c) && !editable(row, c)) break
    }
    // A split's amount and category are its lines: Tab opens them.
    if (row.splits && splitColumns.has(columns[col])) {
      openSplit(cursor.row)
      return true
    }
    setCursor((cur) => ({ ...cur, col }))
    setCaretPoint(null)
    setEdit(cellText(row, columns[col]))
    setPick(0)
    setNavigated(false)
    return true
  }

  // ---------- saving (:w)

  /**
   * Saves the buffer (:w). Standard mode saves as it goes (ADR-155) and
   * leaves out `except`, the transaction being typed in, which stays as it
   * is, as does anything changed while the request was out.
   */
  async function save(except: string | null = null): Promise<boolean> {
    // New rows left blank are not saved (ADR-149), the one typed in aside.
    const kept = rows.filter((r) => !isBlankNew(r) || r.id === except)
    const found = new Map<string, RowProblem>()
    kept.forEach((row) => {
      if (row.id === except || rowStatus(row, ctx) === 'clean') return
      const p = validateRow(row, ctx)
      if (p && !found.has(row.id)) found.set(row.id, p)
    })
    // Standard mode saves what it can; lines with problems wait.
    if (found.size > 0) {
      reportProblems(found)
      if (!standard) return false
    }
    const held = (r: Row) => r.id === except || found.has(r.id)

    // One upsert per transaction, though it may be on several rows.
    const sent = new Set<string>()
    // A transaction whose place in its day is all that changed is sent as
    // an order, without writing it again (ADR-178).
    const orders = kept
      .filter((r) => !held(r) && orderOnly(r, ctx))
      .filter((r) => !sent.has(r.id) && Boolean(sent.add(r.id)))
      .map((r) => ({ id: r.id, dayOrder: r.dayOrder ?? 0 }))
    const upserts = kept
      .filter((r) => !held(r) && !r.deleted && rowStatus(r, ctx) !== 'clean')
      .filter((r) => !sent.has(r.id) && Boolean(sent.add(r.id)))
      .map((r) => saveInput(r, ctx))
    const deletes = [
      ...new Set(
        kept.filter((r) => !held(r) && r.deleted && r.base).map((r) => r.id),
      ),
    ]
    if (upserts.length === 0 && deletes.length === 0 && orders.length === 0) {
      if (found.size > 0) return false
      if (kept.length < rows.length) {
        const keep = new Set(kept.map((r) => r.key))
        setRows((now) =>
          now.filter((r) => keep.has(r.key) || !rows.includes(r)),
        )
        setCursor((c) => ({ ...c, row: clamp(c.row, kept.length) }))
        if (!standard) say('空白的新交易沒有儲存')
      } else if (!standard) say('沒有需要儲存的變更')
      return true
    }
    // What was sent, to tell it from what changed while it was out.
    const sentRows = new Map(
      kept
        .filter((r) => !held(r) && rowStatus(r, ctx) !== 'clean')
        .map((r) => [r.key, JSON.stringify(r)]),
    )

    // Kept balances the user did not touch: their amounts may move (ADR-150).
    const keptBefore = new Map(
      kept
        .filter((r) => r.anchor && rowStatus(r, ctx) === 'clean')
        .map((r) => [r.key, r.amount]),
    )
    // Instalment plans waiting on rows go first (ADR-177): made with the
    // same schedule every time, so a :w that fails after them only makes
    // them again; a purchase deleted takes its plan with it.
    const planUpserts: Array<ScheduleInput> = []
    const planDeletes: Array<string> = []
    const planned = new Set<string>()
    for (const r of kept) {
      if (held(r) || planned.has(r.id)) continue
      const saved = savedInstallments?.get(r.id)
      if (r.deleted && r.base && saved) {
        planned.add(r.id)
        planDeletes.push(saved.scheduleId)
        continue
      }
      const p = r.plan
      if (!p || r.deleted) continue
      planned.add(r.id)
      if ('remove' in p) {
        planDeletes.push(p.scheduleId)
        continue
      }
      const plan = installmentPlan(
        { ...r, amount: p.total },
        p.count,
        p.scheduleId,
        isoDate(today),
        p.rate,
        sinceOf(r),
      )
      if (typeof plan === 'string')
        return reportProblems(
          new Map([[r.id, { field: 'outflow', message: plan }]]),
        )
      planUpserts.push(plan.input)
    }
    setSaving(true)
    try {
      if (planUpserts.length > 0 || planDeletes.length > 0) {
        const { error } = await api.POST(
          '/budgets/{budgetId}/schedules/batch',
          {
            params: { path: { budgetId } },
            body: {
              upserts: planUpserts,
              deletes: planDeletes,
              installments: true,
            },
          },
        )
        if (error) {
          const problem = 'errors' in error ? error.errors.at(0) : error
          say(
            `沒有儲存：分期${problem ? messageFor(problem.code, problem.message) : '無法建立'}`,
            'error',
          )
          return false
        }
      }
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/transactions/batch',
        {
          params: { path: { budgetId } },
          body: { upserts, deletes, orders },
        },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const fromServer = new Map<string, RowProblem>()
        for (const p of error.errors) {
          fromServer.set(p.id, {
            field: problemColumn(p.field),
            message: problemMessages[p.code] ?? p.message,
          })
        }
        return reportProblems(fromServer)
      }
      if (!data) {
        say('儲存失敗，請稍後再試；變更仍保留在草稿裡', 'error')
        return false
      }
      const fresh = await reload()
      if (standard) {
        // Rows still unsaved (the one typed in, and any changed meanwhile)
        // are laid over what was saved; undo keeps working (rebase).
        const now = latest.current
        const left = now.filter(
          (r) =>
            rowStatus(r, ctx) !== 'clean' &&
            sentRows.get(r.key) !== JSON.stringify(r),
        )
        const next = visible(initialRows(fresh, view.accounts, left).rows, now)
        setRows(next)
        setProblems(found)
        // The cursor stays on its row, wherever saving put it.
        setCursor((c) => {
          const at = now[c.row]?.key
          const i = next.findIndex((r) => r.key === at)
          return { ...c, row: i >= 0 ? i : clamp(c.row, next.length) }
        })
        setSavedAt(Date.now())
        return true
      }
      const next = visible(
        bufferRows(fresh.transactions, fresh.upcoming, view.accounts),
        latest.current,
      )
      writeDraft(key, [])
      history.current = { undo: [], redo: [] }
      setRows(next)
      setProblems(new Map())
      setCursor((c) => ({ ...c, row: clamp(c.row, next.length) }))
      const money = (v: number) => formatAmount(v, ctx.minorUnits)
      const moved = next
        .filter((r) => {
          const was = keptBefore.get(r.key)
          return was !== undefined && was !== r.amount
        })
        .map(
          (r) =>
            `${formatDate(r.date)} 的${isAdjustment(r) ? '餘額調整' : '期初餘額'}自動由 ${money(keptBefore.get(r.key) ?? 0)} 改為 ${money(r.amount)}`,
        )
      say(
        `已儲存：${data.upserted} 筆新增或修改，${data.deleted} 筆刪除${orders.length > 0 ? `，${orders.length} 筆調整順序` : ''}${moved.length > 0 ? `；${moved.join('，')}` : ''}`,
      )
      return true
    } catch {
      say('無法連線至伺服器；變更仍保留在草稿裡', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  function reportProblems(found: Map<string, RowProblem>): false {
    setProblems(found)
    const first = rows.findIndex((r) => found.has(r.id))
    const p = found.get(rows[first]?.id ?? '')
    // Standard mode saved on its own: the problem stays on its line, the
    // cursor stays where the user went.
    if (standard) {
      say(
        `${found.size} 筆交易還沒儲存：${p?.message ?? ''}（改好就會儲存）`,
        'error',
      )
      return false
    }
    if (first >= 0) {
      const col = p?.field ? columns.indexOf(p.field) : -1
      setCursor({ row: first, col: col >= 0 ? col : cursor.col })
    }
    say(`${found.size} 筆交易有問題，沒有儲存：${p?.message ?? ''}`, 'error')
    return false
  }

  function discard() {
    const fresh = visible(
      bufferRows(transactions, upcoming, view.accounts),
      rows,
    )
    writeDraft(key, [])
    change(fresh)
    setProblems(new Map())
    setCursor((c) => ({ ...c, row: clamp(c.row, fresh.length) }))
    say('已放棄所有未儲存的變更（u 可以復原）')
  }

  // ---------- 預定 rows and review (ADR-085)

  function messageFor(code: string, fallback: string): string {
    if (problemMessages[code]) return problemMessages[code]
    const known = errorCodeMessage(code)
    return known === '發生未知錯誤' ? fallback : known
  }

  /** The rows a command acts on: the selection it was typed from, or the cursor's. */
  function commandRows(): Array<Row> {
    const keys = new Set(commandKeys.current ?? (current ? [current.key] : []))
    commandKeys.current = null
    return rows.filter((r) => keys.has(r.key))
  }

  /**
   * Reads the register again after the server changed it, keeping every
   * unsaved change (they are laid over it as drafts are).
   */
  async function refresh(): Promise<Array<Row>> {
    const fresh = await reload()
    const kept = rows.filter((r) => rowStatus(r, ctx) !== 'clean')
    const next = visible(initialRows(fresh, view.accounts, kept).rows, rows)
    history.current = { undo: [], redo: [] }
    setRows(next)
    setCursor((c) => ({ ...c, row: clamp(c.row, next.length) }))
    return next
  }

  const seenStamp = useRef(stamp)
  useEffect(() => {
    if (stamp === seenStamp.current) return
    seenStamp.current = stamp
    void refresh()
  })

  /** :post and :skip: each 預定 transaction of the rows, once. */
  async function onOccurrences(targets: Array<Row>, action: 'post' | 'skip') {
    const planned = targets.filter((r) => r.planned)
    if (planned.length === 0) {
      return say('這裡沒有預定列（淡色、標著時鐘的那些）', 'error')
    }
    const edited = planned.filter((r) => rowStatus(r, ctx) !== 'clean')
    if (action === 'post' && edited.length > 0) {
      return say('改過的預定列用 :w 入帳（會照改過的內容）', 'error')
    }
    const seen = new Set<string>()
    const occurrences = planned
      .filter((r) => !seen.has(r.id) && Boolean(seen.add(r.id)))
      .flatMap((r) => (r.planned ? [r.planned] : []))
    setSaving(true)
    try {
      let done = 0
      for (const o of occurrences) {
        const params = { path: { budgetId, scheduleId: o.scheduleId } }
        const body = { occurrence: o.occurrence }
        const { error } =
          action === 'post'
            ? await api.POST(
                '/budgets/{budgetId}/schedules/{scheduleId}/post',
                { params, body },
              )
            : await api.POST(
                '/budgets/{budgetId}/schedules/{scheduleId}/skips',
                // The row may pay several cards (ADR-251): all of it.
                { params, body: { ...body, together: true } },
              )
        if (error) {
          await refresh()
          return say(
            `${done > 0 ? `已處理 ${done} 期；` : ''}${messageFor(error.code, error.message)}`,
            'error',
          )
        }
        done++
      }
      await refresh()
      say(
        action === 'post'
          ? `已入帳 ${done} 期`
          : `已略過 ${done} 期（到排程頁用 :unskip 可以取消）`,
      )
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setSaving(false)
    }
  }

  /**
   * 確認 (`A`, `:review`, a line's button; ADR-239): the transactions among
   * these rows that wait to be looked over are fine as they are, at once.
   * One the user paid is asked the account of first; one changed here is
   * confirmed by saving it.
   */
  async function review(targets: Array<Row>) {
    const seen = new Set<string>()
    const waiting = targets.filter(
      (r) => waitingFor(r, ctx) && !seen.has(r.id) && Boolean(seen.add(r.id)),
    )
    if (waiting.length === 0) {
      return say('這裡沒有待確認的交易（標著 ? 的那些）')
    }
    const unnamed = waiting.filter((r) => waitingFor(r, ctx) === 'account')
    if (unnamed.length === waiting.length) {
      return unnamed.length > 1 && columns.includes('account')
        ? startBulk(
            unnamed.map((r) => r.key),
            'account',
          )
        : nameAccount(unnamed[0])
    }
    const ids = waiting
      .filter((r) => !unnamed.includes(r) && rowStatus(r, ctx) === 'clean')
      .map((r) => r.id)
    if (ids.length === 0) return say('改過的交易，:w 儲存時就一起確認')
    setSaving(true)
    try {
      const { data, error } = await api.POST(
        '/budgets/{budgetId}/transactions/reviewed',
        { params: { path: { budgetId } }, body: { ids } },
      )
      if (error) return say(messageFor(error.code, error.message), 'error')
      const next = await refresh()
      // Through a filtered list, on to the next one that waits.
      if (match) {
        const waits = (r: Row) =>
          waitingFor(r, ctx) !== null && rowStatus(r, ctx) === 'clean'
        const below = next.findIndex((r, i) => i >= cursor.row && waits(r))
        const at = below >= 0 ? below : next.findIndex(waits)
        if (at >= 0) setCursor((c) => ({ ...c, row: at }))
      }
      say(
        `已確認 ${data.reviewed} 筆${
          unnamed.length > 0 ? `；還有 ${unnamed.length} 筆要先選付款帳戶` : ''
        }`,
      )
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setSaving(false)
    }
  }

  /** :schedule: a monthly schedule like the cursor's row, from its next month. */
  async function makeSchedule() {
    commandKeys.current = null
    const row = current
    if (!row) return say('沒有交易，按 o 新增一筆')
    if (row.planned) return say('這一列已經是排程的預定列', 'error')
    const made = scheduleFromRow(row, crypto.randomUUID(), isoDate(today))
    if (typeof made === 'string') return say(made, 'error')
    setSaving(true)
    try {
      const { error } = await api.POST('/budgets/{budgetId}/schedules/batch', {
        params: { path: { budgetId } },
        body: { upserts: [made.input], deletes: [] },
      })
      if (error) {
        const problem = 'errors' in error ? error.errors.at(0) : error
        return say(
          problem ? messageFor(problem.code, problem.message) : '無法建立排程',
          'error',
        )
      }
      await refresh()
      say(
        `已建立排程「${made.input.source}」，第一期 ${formatDate(made.first)}；到「排程」頁可以修改週期和預算方式`,
      )
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setSaving(false)
    }
  }

  /**
   * `:pay` (ADR-170): a new card payment, a transfer into the card of what
   * its latest bill still asks, dated today. On the card's register it is
   * paid from the card's autopay account (else picked); elsewhere into the
   * card named, or the only one.
   */
  async function addPayment(arg: string) {
    const accountId = view.multi
      ? (current?.accountId ?? view.accounts[0])
      : view.accounts[0]
    if (!accountId) return
    const self = ctx.accounts.get(accountId)
    const cards = [...ctx.accounts.values()].filter(
      (a) => a.creditCard && !a.closed,
    )
    let cardId: string
    if (self?.creditCard) cardId = accountId
    else {
      const named = arg
        ? cards.find((a) => a.name === arg)
        : cards.length === 1
          ? cards[0]
          : undefined
      if (!named)
        return say(
          cards.length === 0
            ? '還沒有信用卡帳戶'
            : arg
              ? `找不到信用卡「${arg}」`
              : `要繳哪一張？例如 :pay ${cards[0].name}`,
          'error',
        )
      cardId = named.id
    }
    let due = { amount: 0, closing: null as string | null }
    if (card?.id === cardId) due = paymentDue(card.statements)
    else {
      try {
        const { data } = await api.GET(
          '/budgets/{budgetId}/accounts/{accountId}/statements',
          { params: { path: { budgetId, accountId: cardId } } },
        )
        if (data) due = paymentDue(data)
      } catch {
        // The amount is typed then.
      }
    }
    const from =
      accountId === cardId
        ? (ctx.accounts.get(cardId)?.autopay ?? null)
        : accountId
    const row = paymentRow(
      crypto.randomUUID(),
      isoDate(today),
      accountId,
      cardId,
      from,
      due.amount,
    )
    const index = 0
    change(rows.toSpliced(index, 0, row))
    setOnDetail(null)
    const name = ctx.accounts.get(cardId)?.name ?? ''
    const what = due.amount
      ? `繳${name} ${formatDate(due.closing ?? '')} 結帳的帳單 ${formatAmount(due.amount, ctx.minorUnits)}`
      : `繳${name}：這期已繳清或還沒有帳單，金額自己填`
    if (!row.transferTo) {
      // From which account: picked from the transfers offered.
      setCursor({ row: index, col: columns.indexOf('payee') })
      setEdit('@')
      setPick(0)
      setNavigated(false)
      setBulk(false)
      setMode('insert')
      return say(`${what}；選從哪個帳戶繳`)
    }
    setCursor({ row: index, col: columns.indexOf('date') })
    say(`${what}（金額、日期可以改，:w 儲存）`)
  }

  /** :defer: rows out of the card's latest statement, or back in (ADR-088). */
  async function defer(targets: Array<Row>) {
    if (!card) return say('只有信用卡的明細可以調整帳單', 'error')
    const plan = deferPlan(targets, card.id, card.statements)
    if (typeof plan === 'string') return say(plan, 'error')
    setSaving(true)
    try {
      const { data, error } = await api.PUT(
        '/budgets/{budgetId}/accounts/{accountId}/billing',
        {
          params: { path: { budgetId, accountId: card.id } },
          body: { transactionIds: plan.ids, billed: plan.billed },
        },
      )
      if (error) return say(messageFor(error.code, error.message), 'error')
      await refresh()
      const closing = card.statements.statements.at(0)?.periodEnd ?? ''
      say(
        plan.billed
          ? `已把 ${data.changed} 筆放回 ${formatDate(closing)} 結帳的帳單`
          : `已把 ${data.changed} 筆移到下一期帳單（再 :defer 一次可以放回）`,
      )
    } catch {
      say('無法連線至伺服器', 'error')
    } finally {
      setSaving(false)
    }
  }

  /**
   * :installment N: the cursor's purchase becomes its first instalment (an
   * unsaved change, :w) and a schedule holds the rest (ADR-091).
   */
  /**
   * Splits the cursor's purchase into `n` instalments at a yearly `rate`
   * (ADR-171, ADR-172), makes its plan again (ADR-173, a `newTotal` being
   * its 支出 typed, ADR-176), or takes it back (`n` 0). Nothing is saved
   * here: the row becomes the plan's first period with the plan waiting on
   * it, the status line saying what the plan comes to, and :w saves both
   * (ADR-177), one undo step as any change.
   */
  function installment(n: number, rate = 0, newTotal?: number) {
    commandKeys.current = null
    const row = current
    if (!row) return say('沒有交易，按 o 新增一筆')
    if (row.planned) return say('預定列不能分期', 'error')
    const existing = installmentOf(row)
    if (existing && existing.total === null)
      return say('這筆分期是之前建立的，沒有記錄總額，不能在這裡改', 'error')
    const saved = savedInstallments?.get(row.id)
    const money = (v: number) => formatAmount(-v, ctx.minorUnits)
    const pendingTotal = row.plan?.total
    const total = newTotal ?? existing?.total ?? pendingTotal ?? row.amount
    if (n === 0) {
      if (!existing) return
      updateRow(cursor.row, {
        amount: total,
        plan: saved
          ? { scheduleId: saved.scheduleId, remove: true, total }
          : undefined,
      })
      return say(
        saved
          ? `取消分期：這筆改回全額 ${money(total)}，已入帳的期數會刪掉（:w 儲存，u 復原）`
          : `已取消分期：這筆改回全額 ${money(total)}`,
      )
    }
    const scheduleId =
      existing?.scheduleId ??
      row.plan?.scheduleId ??
      saved?.scheduleId ??
      crypto.randomUUID()
    const plan = installmentPlan(
      { ...row, amount: total },
      n,
      scheduleId,
      isoDate(today),
      rate,
      sinceOf(row),
    )
    if (typeof plan === 'string') return say(plan, 'error')
    updateRow(cursor.row, {
      amount: plan.first,
      plan: { scheduleId, count: n, rate, total },
    })
    const dates = nextOccurrences(
      plan.input.rule,
      plan.input.start,
      'noShift',
      plan.input.start,
      plan.left,
    ).map((o) => formatDate(o.nominal))
    const when =
      dates.length > 3 ? `${dates.slice(0, 3).join('、')}…` : dates.join('、')
    const each =
      plan.first === plan.each
        ? `每期 ${money(plan.each)}`
        : `第 1 期 ${money(plan.first)}，之後每期 ${money(plan.each)}`
    say(
      `預覽 ${n} 期：${each}，其餘 ${plan.left} 期在 ${when}${
        plan.due > 0 ? `；已到期的 ${plan.due} 期 :w 後入帳` : ''
      }${saved ? '；已入帳的期數會照新的計畫重新入帳' : ''}（:w 儲存，u 復原）`,
    )
  }

  /**
   * :balance [日期] 金額: a 餘額調整 row that keeps the account's balance at
   * the end of that day (today without a date), saved with :w (ADR-150).
   */
  function addAdjustment(args: Array<string>) {
    commandKeys.current = null
    const usage =
      '例如 :balance 12500，或 :balance 12/15 12500（那天結束時的餘額）'
    if (args.length === 0 || args.length > 2) return say(usage, 'error')
    const date = args.length === 2 ? parseDate(args[0], today) : isoDate(today)
    if (!date) return say(`看不懂的日期：${args[0]}`, 'error')
    const balance = evalAmount(args.at(-1) ?? '', ctx.minorUnits)
    if (balance === null) return say(`看不懂的金額：${args.at(-1)}`, 'error')
    // The adjustment is what the balance lacks, read from every row.
    if (match)
      return say('篩選時不能調整餘額：先取消篩選（:nofilter）', 'error')
    const near = rows.at(cursor.row)
    const accountId = view.multi ? near?.accountId : view.accounts[0]
    if (!accountId) return say('先把游標移到要調整的帳戶的交易上', 'error')
    if (ctx.accounts.get(accountId)?.splitting) {
      return say('朋友、群組和待確認付款帳戶的餘額由分帳決定', 'error')
    }
    const row = adjustmentRow(
      crypto.randomUUID(),
      date,
      accountId,
      balance,
      rows,
      ctx,
    )
    // Newest first: above the first row of its day or earlier.
    const first = rows.findIndex((r) => r.date <= date)
    const index = first < 0 ? rows.length : first
    change(rows.toSpliced(index, 0, row))
    setCursor((c) => ({ ...c, row: index }))
    const money = (v: number) => formatAmount(v, ctx.minorUnits)
    say(
      `${formatDate(date)} 結束時的餘額設為 ${money(balance)}，調整 ${money(row.amount)}；之前補記的交易不會改變這個餘額（:w 儲存）`,
    )
  }

  async function runCommand(raw: string) {
    const cmd = raw.trim()
    setMode('normal')
    setCommand('')
    if (/^bal(ance)?(\s|$)/.test(cmd)) {
      addAdjustment(cmd.split(/\s+/).slice(1))
    } else if (cmd === 'post') {
      await onOccurrences(commandRows(), 'post')
    } else if (cmd === 'skip') {
      await onOccurrences(commandRows(), 'skip')
    } else if (cmd === 'review') {
      await review(commandRows())
    } else if (cmd === 'defer') {
      await defer(commandRows())
    } else if (/^pay(\s|$)/.test(cmd)) {
      await addPayment(cmd.slice(3).trim())
    } else if (/^inst(allments?)?(\s|$)/.test(cmd)) {
      const n = Number(cmd.split(/\s+/)[1])
      if (!n) return say('要分幾期？例如 :installment 12', 'error')
      await installment(n)
    } else if (cmd === 'schedule' || cmd === 'sched') {
      await makeSchedule()
    } else if (cmd === 'w') {
      await save()
    } else if (cmd === 'wq' || cmd === 'x') {
      if (await save()) onQuit()
    } else if (cmd === 'q') {
      if (dirty > 0) {
        say(`還有 ${dirty} 筆未儲存（:w 儲存，:q! 離開並保留草稿）`, 'error')
      } else {
        onQuit()
      }
    } else if (cmd === 'q!') {
      onQuit()
    } else if (cmd === 'e!') {
      discard()
    } else if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^filter(\s|$)/.test(cmd)) {
      applyFilter(cmd.slice(6).trim())
    } else if (cmd === 'nofilter' || cmd === 'nofil') {
      applyFilter('')
    } else if (cmd === 'sp' || cmd === 'split') {
      openSplit(cursor.row)
    } else if (/^\d+$/.test(cmd)) {
      moveTo(Number(cmd) - 1, cursor.col)
    } else if (cmd) {
      say(`不認得的指令：${cmd}`, 'error')
    }
  }

  /** :filter and :nofilter (ADR-194): the page reads the register again. */
  function applyFilter(text: string) {
    if (!onFilter) return
    const problem = onFilter(text)
    if (problem) say(problem, 'error')
  }

  // ---------- keys (named as Vim writes them; mappings come first, ADR-070)

  function runNormal(k: Key): boolean {
    if (saving) return false
    const p = pending.current
    const visual = mode === 'visual'
    // While the split window is open the register above it only moves.
    if (
      splitting &&
      !p.op &&
      changingKeys.has(k) &&
      !(visual && (k === 'o' || k === 'O'))
    ) {
      say('拆分視窗還開著：回到下面的拆分視窗按 q 完成，才能修改明細')
      return true
    }
    // A count before a motion or command: 5j, 3dd.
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
    // dd, 3yy: this row and the ones under it.
    const counted = { from: cursor.row, to: cursor.row + count - 1 }

    if (p.op) {
      const op = p.op + k
      if (op === 'dd') return done(() => deleteRange(counted))
      if (op === 'yy') return done(() => yank(counted))
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
      if (!visual && (op === 'za' || op === 'zo' || op === 'zc'))
        return done(() =>
          toggleDetails(
            cursor.row,
            op === 'zo',
            op === 'za' ? undefined : op === 'zo',
          ),
        )
      if (op === 'gv') {
        return done(() => {
          const last = lastVisual.current
          if (!last) return say('還沒有選取過（V 開始選取）')
          startVisual(last.anchor, last.row)
        })
      }
      // Vim's window commands (ADR-072), reached through mappings.
      const dir = p.op === '<C-w>' ? windowDirection(k) : null
      if (dir) return done(() => movePane(dir, gridRef.current))
      pending.current = { count: '', op: '' }
      return true
    }

    // Motions, in normal and visual mode alike.
    switch (k) {
      case 'j':
      case '<Down>':
        return done(() =>
          visual ? moveTo(cursor.row + count, cursor.col) : down(count),
        )
      case 'k':
      case '<Up>':
        return done(() =>
          visual ? moveTo(cursor.row - count, cursor.col) : up(count),
        )
      case 'l':
      case '<Right>':
      case 'w':
        return done(() =>
          atDetail && !visual
            ? setDetailCell((c) => Math.min(2, c + count))
            : moveTo(cursor.row, cursor.col + count),
        )
      case 'h':
      case '<Left>':
      case 'b':
        return done(() =>
          atDetail && !visual
            ? setDetailCell((c) => Math.max(0, c - count))
            : moveTo(cursor.row, cursor.col - count),
        )
      case '<Tab>':
        return done(() => moveTo(cursor.row, cursor.col + 1))
      case '<S-Tab>':
        return done(() => moveTo(cursor.row, cursor.col - 1))
      case '0':
      case '^':
      case '<Home>':
        return done(() => moveTo(cursor.row, 0))
      case '$':
      case '<End>':
        return done(() => moveTo(cursor.row, columns.length - 1))
      case 'G':
        return done(() =>
          moveTo(p.count ? count - 1 : rows.length - 1, cursor.col),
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
      // The order within a day, as editors move lines (ADR-178).
      case '<M-j>':
      case '<M-Down>':
        return done(() => moveRows(targetKeys(), count))
      case '<M-k>':
      case '<M-Up>':
        return done(() => moveRows(targetKeys(), -count))
      case 'g':
      case 'z':
      case '<C-w>':
        pending.current = { count: p.count, op: k }
        return true
      case ':':
        return done(() => {
          commandKeys.current = null
          if (visual && selection) {
            commandKeys.current = transactionKeys(selection)
            endVisual()
          }
          setCommand('')
          setMode('command')
        })
      case '?':
        return done(() => setHelp(true))
      // The whole of the cell, as Vim's K looks up the word: a cut-off
      // note, every invoice number of a transaction.
      case 'K':
        return done(() => {
          if (!current) return
          // The invoice numbers in the popover hovering shows.
          // Several: one shows in full already.
          if (
            column === 'invoice' &&
            !atDetail &&
            invoiceNumbers(invoiceOf(current) ?? '').length > 1
          )
            return setPeek(current.key)
          const text =
            column === 'account'
              ? accountName(current.accountId)
              : cellText(current, column)
          say(text ? `${labels[column]}：${text}` : `${labels[column]}是空的`)
        })
      case '/':
        return done(() => {
          if (visual) endVisual()
          filterInput?.current?.focus()
          filterInput?.current?.select()
        })
      case '<C-s>':
      case '<D-s>':
        return done(() => {
          if (visual) endVisual()
          void save()
        })
    }

    if (visual) {
      const range = selection ?? counted
      switch (k) {
        case '<Esc>':
        case '<C-c>':
        case 'v':
        case 'V':
          return done(endVisual)
        // The other end of the selection.
        case 'o':
        case 'O':
          return done(() => {
            setAnchor(cursor.row)
            setCursor((c) => ({ ...c, row: anchor }))
          })
        case 'd':
        case 'D':
        case 'X':
          return done(() => {
            endVisual()
            deleteRange(range)
          })
        case 'y':
        case 'Y':
          return done(() => {
            endVisual()
            yank(range)
          })
        case 'x':
          return done(() => {
            endVisual()
            toggleCleared(range)
          })
        case 'A':
          return done(() => {
            endVisual()
            void review(rowsOf(transactionKeys(range)))
          })
        case 'c':
        case 's':
          return done(() => changeSelection(range))
        default:
          pending.current = { count: '', op: '' }
          return false
      }
    }

    // On the detail line i changes the account; what acts on rows waits
    // for the cursor to go back to one.
    if (atDetail) {
      switch (k) {
        case 'i':
        case 'a':
        case '<CR>':
        case '<F2>':
          return done(() => startDetailEdit())
        case 'c':
        case 's':
          return done(() => startDetailEdit(true))
        case 'v':
        case 'V':
        case 'd':
        case 'y':
        case 'o':
        case 'O':
        case 'p':
        case 'P':
        case 'x':
        case '.':
          return done(() =>
            say(
              '游標在帳戶那一行：i 換帳戶，zc 收起；要動交易先回到交易那一列',
            ),
          )
      }
    }

    switch (k) {
      case 'v':
      case 'V':
        return done(() => startVisual(cursor.row, cursor.row + count - 1))
      case 'd':
      case 'y':
        pending.current = { count: p.count, op: k }
        return true
      case 'i':
      case 'a':
      case '<CR>':
      case '<F2>':
        return done(() => startInsertAt(cursor.row, cursor.col))
      case 'c':
      case 's':
        return done(() => startInsertAt(cursor.row, cursor.col, true))
      case 'o':
        return done(() => openRow(rows.length === 0 ? 0 : cursor.row + 1))
      case 'O':
        return done(() => openRow(cursor.row))
      case 'p':
        return done(() => paste(true))
      case 'P':
        return done(() => paste(false))
      case 'x':
        return done(() => toggleCleared(counted))
      case 'A':
        return done(() => void review(rowsOf(transactionKeys(counted))))
      case 'u':
        return done(undo)
      case '<C-r>':
        return done(redo)
      case '.':
        return done(repeat)
      case '<Esc>':
        return done(() => setMessage(null))
      default:
        pending.current = { count: '', op: '' }
        return false
    }
  }

  function runInsert(k: Key): boolean {
    if (atDetail && detailCell > 0) {
      switch (k) {
        case '<CR>':
        case '<Esc>':
        case '<Tab>':
        case '<S-Tab>':
          commitInstallmentCell()
          return true
        case '<C-c>':
          setMode('normal')
          return true
      }
      if ([...k].length === 1) {
        setEdit((e) => e + k)
        return true
      }
      return false
    }
    const options = suggestions()
    switch (k) {
      case '<C-n>':
      case '<Down>':
        opened.current = null
        setPick(nextPick(options.length, takenIndex(options), 1))
        setNavigated(true)
        return true
      case '<C-p>':
      case '<Up>':
        opened.current = null
        setPick(nextPick(options.length, takenIndex(options), -1))
        setNavigated(true)
        return true
      case '<Tab>':
        finishCell('next')
        return true
      case '<S-Tab>':
        finishCell('prev')
        return true
      // Enter takes the suggestion; Esc leaves the typed text as it is.
      case '<CR>':
        finishCell('stay')
        return true
      case '<Esc>': {
        // Esc keeps what was typed, or the suggestion picked with the keys;
        // a new row stays even when blank, so its date can be changed first
        // (ADR-149). Ctrl-c or `u` takes it away.
        const text = navigated ? chosenText() : edit
        if (text === SPLIT) openSplit(cursor.row)
        else if (commitCell(text, true)) setMode('normal')
        return true
      }
      case '<C-c>':
        if (dropOpened()) return true
        if (bulk) endVisual()
        setMode('normal')
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (commitCell(edit)) {
          setMode('normal')
          void save()
        }
        return true
      default:
        // Characters from a mapping are typed into the cell.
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
        setMode('normal')
        setCommand('')
        return true
      case '<BS>':
        if (command !== '') return false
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

  // ---------- standard mode (ADR-155): pointer, ticks and ordinary keys

  function tickRange(from: number, to: number) {
    const lo = clamp(Math.min(from, to))
    const hi = clamp(Math.max(from, to))
    setTicked(new Set(rows.slice(lo, hi + 1).map((r) => r.id)))
  }

  function toggleTick(index: number) {
    const row = rows.at(index)
    if (!row) return
    const next = new Set(ticked)
    if (next.has(row.id)) next.delete(row.id)
    else next.add(row.id)
    setTicked(next)
    tickFrom.current = index
  }

  /** A click on a cell: edit it at once (Shift and Ctrl/⌘ tick instead). */
  function standardPick(
    index: number,
    col: number,
    how: { shift: boolean; toggle: boolean; x: number; y: number },
  ) {
    if (mode === 'insert') {
      const text = chosenText()
      if (text === SPLIT) return openSplit(cursor.row)
      if (!commitCell(text)) return
    }
    setMode('normal')
    setCursor({ row: index, col })
    if (how.shift) return tickRange(tickFrom.current, index)
    if (how.toggle) return toggleTick(index)
    tickFrom.current = index
    if (splitting) return
    setCaretPoint({ x: how.x, y: how.y })
    startInsertAt(index, col)
  }

  /** Starts editing the cursor's cell from the keyboard. */
  function editHere(first?: string) {
    setCaretPoint(null)
    startInsertAt(cursor.row, cursor.col, first !== undefined)
    if (first !== undefined) setEdit(first)
  }

  /** Ordinary keys on the grid in standard mode; false leaves them to the browser. */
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
          setTicked(new Set(rows.map((r) => r.id)))
          return true
        case 's':
          tried.current = ''
          void save(null)
          return true
        // Ctrl-C and Ctrl-V are the copy and paste events' (onCopy, onPaste).
        case 'd':
          duplicateRows(targetKeys())
          return true
        case 'home':
          moveTo(0, cursor.col)
          return true
        case 'end':
          moveTo(rows.length - 1, cursor.col)
          return true
        default:
          return false
      }
    }
    if (e.altKey) {
      // The order within a day (ADR-178).
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return false
      moveRows(targetKeys(), e.key === 'ArrowDown' ? 1 : -1)
      return true
    }
    switch (e.key) {
      case 'ArrowDown':
        if (!e.shiftKey) down(1)
        else step(cursor.row + 1)
        return true
      case 'ArrowUp':
        if (!e.shiftKey) up(1)
        else step(cursor.row - 1)
        return true
      case 'ArrowRight':
        if (atDetail) setDetailCell((c) => Math.min(2, c + 1))
        else moveTo(cursor.row, cursor.col + 1)
        return true
      case 'ArrowLeft':
        if (atDetail) setDetailCell((c) => Math.max(0, c - 1))
        else moveTo(cursor.row, cursor.col - 1)
        return true
      case 'Tab':
        moveTo(cursor.row, cursor.col + (e.shiftKey ? -1 : 1))
        return true
      case 'Home':
        moveTo(cursor.row, 0)
        return true
      case 'End':
        moveTo(cursor.row, columns.length - 1)
        return true
      case 'PageDown':
        moveTo(cursor.row + scroll.page(), cursor.col)
        return true
      case 'PageUp':
        moveTo(cursor.row - scroll.page(), cursor.col)
        return true
      case 'Enter':
      case 'F2':
        if (atDetail) startDetailEdit()
        else editHere()
        return true
      case ' ':
        toggleTick(cursor.row)
        return true
      case 'Delete':
      case 'Backspace':
        if (atDetail) say('帳戶不能清空：點一下換成別的帳戶')
        else deleteRows(targetKeys())
        return true
      case 'Escape':
        setTicked(new Set())
        setMessage(null)
        return true
      case ':':
        // The command line stays in standard mode (ADR-155), on the ticked lines.
        commandKeys.current = ticked.size > 0 ? targetKeys() : null
        setCommand('')
        setMode('command')
        return true
    }
    // Typing a character edits the cell, starting with it.
    if ([...e.key].length === 1) {
      if (atDetail) {
        startDetailEdit(true)
        setEdit(e.key)
      } else editHere(e.key)
      return true
    }
    return false
  }

  /** Keys in the cell editor in standard mode. */
  function standardEditKey(e: React.KeyboardEvent): boolean {
    if (atDetail && detailCell > 0) {
      if (e.key === 'Enter' || e.key === 'Tab') {
        commitInstallmentCell()
        return true
      }
      if (e.key === 'Escape') {
        setMode('normal')
        return true
      }
      return false
    }
    const options = suggestions()
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      if (finishCell('stay')) {
        tried.current = ''
        void save(null)
      }
      return true
    }
    if (ctrl || e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const below = e.key === 'ArrowDown'
        // In a list: its options; otherwise the line below or above.
        if (options.length > 0) return runInsert(below ? '<Down>' : '<Up>')
        if (finishCell('stay'))
          moveTo(cursor.row + (below ? 1 : -1), cursor.col)
        return true
      }
      case 'Tab':
        finishCell(e.shiftKey ? 'prev' : 'next')
        return true
      // Enter keeps the cell and goes to the line below, as a spreadsheet.
      case 'Enter':
        if (finishCell('stay') && !bulk) moveTo(cursor.row + 1, cursor.col)
        return true
      // Esc gives the cell up.
      case 'Escape':
        return runInsert('<C-c>')
    }
    return false
  }

  /** The context menu opens on a line: on the ticked ones if it is one of them. */
  function onContextLine(e: React.MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-row-id]')
    const index = el ? rows.findIndex((r) => r.key === el.dataset.rowId) : -1
    if (index < 0) return
    if (mode === 'insert') {
      const text = chosenText()
      if (text !== SPLIT && !commitCell(text)) return
      setMode('normal')
    }
    if (standard) {
      if (!ticked.has(rows[index].id)) setTicked(new Set())
    } else if (mode === 'visual') {
      // On the selection the menu acts on it; elsewhere on that line alone.
      if (selection && index >= selection.from && index <= selection.to) return
      endVisual()
    }
    const col = Number(
      (e.target as HTMLElement).closest<HTMLElement>('[data-col]')?.dataset.col,
    )
    setCursor((c) => ({ row: index, col: Number.isNaN(col) ? c.col : col }))
  }

  /** A `:` command from a menu, on what the menu acts on. */
  function menuCommand(c: { name: string; args: string }) {
    commandKeys.current = targetKeys()
    if (c.args) {
      setCommand(`${c.name} `)
      setMode('command')
      return
    }
    void runCommand(c.name)
  }

  async function pasteFromMenu() {
    try {
      pasteText(await navigator.clipboard.readText())
    } catch {
      // Reading the clipboard was not allowed: the rows copied here.
      paste(true)
    }
  }

  /** The context menu's items, on what `targetKeys()` names. */
  function lineMenu() {
    const keys = targetKeys()
    const chosen = rows.filter((r) => keys.includes(r.key))
    const n = chosen.length
    const some = n > 0
    const planned = chosen.some((r) => r.planned)
    const waiting = chosen.filter((r) => waitingFor(r, ctx))
    // A menu action ends a visual selection, as its key would.
    const act = (run: () => void) => () => {
      if (mode === 'visual') endVisual()
      run()
    }
    const cmd = (name: string, args = '') =>
      act(() => menuCommand({ name, args }))
    /** The key that does the same: Vim's, or the standard mode's. */
    const shortcut = (vim: string, plain: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    return (
      <>
        {waiting.length > 0 && (
          <>
            <ContextMenuItem onSelect={act(() => void review(waiting))}>
              {waiting.every((r) => waitingFor(r, ctx) === 'account')
                ? '選付款帳戶'
                : '確認'}
              {waiting.length > 1 ? ` ${waiting.length} 筆` : ''}
              {shortcut('A', '')}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem
          disabled={!some}
          onSelect={act(() => copyToClipboard(keys))}
        >
          複製{n > 1 ? ` ${n} 筆` : ''}
          {shortcut('yy', 'Ctrl-C')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={act(() => void pasteFromMenu())}>
          貼上
          {shortcut('p', 'Ctrl-V')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!some}
          onSelect={act(() => duplicateRows(keys))}
        >
          複製成新交易
          {shortcut('', 'Ctrl-D')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={act(() => openRow(firstIndex(keys)))}>
          新增交易
          {shortcut('o', '')}
        </ContextMenuItem>
        {n === 1 && !chosen[0].locked && !chosen[0].deleted && (
          <ContextMenuItem onSelect={act(() => openSplit(firstIndex(keys)))}>
            拆分到多個類別
          </ContextMenuItem>
        )}
        <ContextMenuItem
          disabled={!some}
          onSelect={act(() => toggleClearedRows(keys))}
        >
          核對／取消核對
          {shortcut('x', '')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!some}
          onSelect={act(() => moveRows(keys, -1))}
        >
          在當天往上移
          {shortcut('Alt-k', 'Alt-↑')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!some}
          onSelect={act(() => moveRows(keys, 1))}
        >
          在當天往下移
          {shortcut('Alt-j', 'Alt-↓')}
        </ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={!some}>更多</ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-56">
            {planned && (
              <>
                <ContextMenuItem onSelect={cmd('post')}>
                  預定的照原樣入帳
                </ContextMenuItem>
                <ContextMenuItem onSelect={cmd('skip')}>
                  略過這一期
                </ContextMenuItem>
              </>
            )}
            <ContextMenuItem onSelect={cmd('schedule')}>
              用這筆建立排程
            </ContextMenuItem>
            <ContextMenuItem onSelect={cmd('defer')}>
              移到下一期帳單
            </ContextMenuItem>
            <ContextMenuItem onSelect={act(() => void addPayment(''))}>
              新增卡費繳款{shortcut(':pay', '')}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={act(() => {
                if (!current) return
                setExpanded((m) => new Set(m).add(current.key))
                setOnDetail(current.key)
                setDetailCell(1)
                startInstallmentEdit(current, 1)
              })}
            >
              分期付款…
            </ContextMenuItem>
            <ContextMenuItem onSelect={cmd('balance', '12500')}>
              調整餘額…
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          disabled={!some}
          onSelect={act(() => deleteRows(keys))}
        >
          {chosen.length > 0 && chosen.every((r) => r.deleted)
            ? '取消刪除'
            : `刪除${n > 1 ? ` ${n} 筆` : ''}`}
          {shortcut('dd', 'Delete')}
        </ContextMenuItem>
      </>
    )
  }

  const feed = useKeyFeed(keymap, 'register', (k) => {
    // K's popover stays until the next key.
    if (peek !== null) setPeek(null)
    if (mode === 'insert') return runInsert(k)
    if (mode === 'command') return runCommandKey(k)
    return runNormal(k)
  })

  // ---------- render

  /**
   * The line of each waiting transaction that has its button: the
   * payment's own when its account is asked for, else the first shown.
   */
  const confirmOn = new Map<string, string>()
  for (const r of rows) {
    const waits = waitingFor(r, ctx)
    if (
      waits &&
      (!confirmOn.has(r.id) || (waits === 'account' && onPaymentSide(r, ctx)))
    )
      confirmOn.set(r.id, r.key)
  }

  const options = suggestions()
  const problem = current ? problems.get(current.id) : undefined
  /** On a card's row: which statement it is billed in. */
  const billing =
    card && current && mode === 'normal'
      ? billingText(current, card.statements)
      : null
  /** On an opening balance or adjustment: the balance it keeps (ADR-150). */
  const keptBalance = current && mode === 'normal' ? anchorOf(current) : null
  const keeping =
    current && keptBalance !== null
      ? `${formatDate(current.date)}${isAdjustment(current) ? '結束時' : '開始時'}的餘額固定是 ${formatAmount(keptBalance, ctx.minorUnits)}：補記更早的交易不會改變它，金額由系統計算`
      : null
  /** On a row that waits to be looked over: why, and what confirms it. */
  const waitHint =
    current && mode === 'normal'
      ? waitingHint(
          current,
          ctx,
          { changed: statuses[cursor.row] !== 'clean', standard },
          (v) => formatAmount(v, ctx.minorUnits),
        )
      : null
  const line =
    mode === 'command'
      ? null
      : (message ??
        (problem ? { text: problem.message, tone: 'error' as const } : null) ??
        (billing && !waitHint
          ? { text: billing, tone: 'info' as const }
          : null) ??
        (keeping ? { text: keeping, tone: 'info' as const } : null))

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          ticked={ticked.size}
          savedAt={savedAt}
          onAdd={() => openRow(0)}
          addLabel="新增交易"
          unit="筆"
          actions={[
            ...(rows.some((r) => ticked.has(r.id) && waitingFor(r, ctx))
              ? [
                  {
                    label: '確認',
                    run: () => void review(rowsOf(targetKeys())),
                  },
                ]
              : []),
            { label: '複製', run: () => copyToClipboard(targetKeys()) },
            { label: '核對', run: () => toggleClearedRows(targetKeys()) },
            {
              label: '刪除',
              run: () => deleteRows(targetKeys()),
              destructive: true,
            },
          ]}
          onUntick={() => setTicked(new Set())}
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
        />
      )}
      <div
        ref={gridRef}
        tabIndex={0}
        role="grid"
        aria-label="帳戶明細"
        aria-rowcount={rows.length}
        data-pane="register"
        data-editor
        onKeyDown={
          standard
            ? (e) => {
                if (e.target !== e.currentTarget || e.nativeEvent.isComposing)
                  return
                if (mode !== 'insert' && mode !== 'command' && standardKey(e))
                  e.preventDefault()
              }
            : mode === 'normal'
              ? feed.onNormalKeyDown
              : mode === 'visual'
                ? feed.onVisualKeyDown
                : undefined
        }
        onCopy={(e) => {
          if (!standard || e.target !== e.currentTarget) return
          e.preventDefault()
          copyToClipboard(targetKeys())
        }}
        onPaste={(e) => {
          if (!standard || e.target !== e.currentTarget) return
          e.preventDefault()
          pasteText(e.clipboardData.getData('text/plain'))
        }}
        // No focus ring: the cursor shows focus, bright only while the grid has it.
        className="group flex min-h-0 flex-1 flex-col rounded-md border border-rule outline-none"
      >
        <ContextMenu modal={false}>
          <ContextMenuTrigger asChild>
            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-auto"
              onContextMenu={onContextLine}
              // Standard mode: a click beside the lines closes the cell, which saves it.
              onMouseDown={
                standard
                  ? (e) => {
                      const target = e.target as HTMLElement
                      if (
                        mode !== 'insert' ||
                        e.button !== 0 ||
                        target.closest('[data-row-id], [data-cell-editor]')
                      )
                        return
                      e.preventDefault()
                      const text = chosenText()
                      if (text === SPLIT) return openSplit(cursor.row)
                      if (commitCell(text)) {
                        setMode('normal')
                        gridRef.current?.focus({ preventScroll: true })
                      }
                    }
                  : undefined
              }
            >
              <div style={{ width: layout.width }} className="relative">
                {/* Header */}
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
                    <span className="flex items-center justify-center">
                      <Checkbox
                        aria-label="勾選全部"
                        checked={
                          ticked.size === 0
                            ? false
                            : ticked.size >= new Set(rows.map((r) => r.id)).size
                              ? true
                              : 'indeterminate'
                        }
                        onCheckedChange={(on) =>
                          setTicked(
                            on === true
                              ? new Set(rows.map((r) => r.id))
                              : new Set(),
                          )
                        }
                      />
                    </span>
                  ) : (
                    <span />
                  )}
                  {columns.map((c) => (
                    <span
                      key={c}
                      role="columnheader"
                      className={cn(
                        'flex items-center px-2',
                        (c === 'outflow' || c === 'inflow') && 'justify-end',
                        c === 'cleared' && 'justify-center',
                      )}
                    >
                      {labels[c]}
                    </span>
                  ))}
                  <span
                    role="columnheader"
                    className="flex items-center justify-end px-2"
                    title={
                      match
                        ? '篩選時是篩出來的交易由舊到新的累計，不是帳戶餘額'
                        : undefined
                    }
                  >
                    {match ? '累計' : '餘額'}
                  </span>
                </div>

                {rows.length === 0 &&
                  (match ? (
                    <p className="px-4 py-6 text-sm text-muted-foreground">
                      沒有符合篩選的交易。
                    </p>
                  ) : standard ? (
                    <p className="px-4 py-6 text-sm text-muted-foreground">
                      還沒有交易。按下方的「新增交易」，或從試算表複製幾列貼上。
                    </p>
                  ) : (
                    <p className="px-4 py-6 text-sm text-muted-foreground">
                      還沒有交易。按{' '}
                      <kbd className="font-mono text-foreground">o</kbd>{' '}
                      新增一筆。
                    </p>
                  ))}

                <div
                  style={{ height: virtualizer.getTotalSize() }}
                  className="relative"
                >
                  {/* The selection, the current row and the cursor: overlays, not per-cell state. */}
                  {selection && (
                    <div
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 border-l-2 border-kraft bg-kraft/15"
                      style={{
                        top: topOf(selection.from),
                        height:
                          topOf(selection.to) +
                          heightOf(selection.to) -
                          topOf(selection.from),
                      }}
                    />
                  )}
                  {current && (
                    <>
                      <div
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 bg-accent/50"
                        style={{
                          top: cursorTop,
                          height: ROW_HEIGHT,
                        }}
                      />
                      {mode !== 'insert' && (
                        <div
                          aria-hidden
                          className="pointer-events-none absolute z-10 border-2 border-kraft/40 group-focus:border-kraft"
                          style={{
                            top: cursorTop,
                            left: atDetail
                              ? detailLefts[detailCell]
                              : layout.lefts[column],
                            width: atDetail
                              ? DETAIL_WIDTHS[detailCell]
                              : layout.widths[column],
                            height: ROW_HEIGHT,
                          }}
                        />
                      )}
                    </>
                  )}

                  {virtualizer.getVirtualItems().map((item) => {
                    const shownLine = lineRows[item.index]
                    const v = { index: shownLine.index }
                    const row = rows[v.index]
                    if (shownLine.detail)
                      return (
                        <DetailRow
                          key={`${row.key}:detail`}
                          row={row}
                          top={item.index * ROW_HEIGHT}
                          lefts={detailLefts}
                          ctx={ctx}
                          installment={installmentOf(row) ?? null}
                          blocked={splitBlocked(row)}
                          onPick={(cell, enter) => {
                            if (mode === 'insert' && !commitCell(edit)) return
                            if (mode === 'visual') endVisual()
                            setMode('normal')
                            setCursor((c) => ({ ...c, row: v.index }))
                            setOnDetail(row.key)
                            setDetailCell(cell)
                            if (!(standard || enter))
                              return void gridRef.current?.focus({
                                preventScroll: true,
                              })
                            if (cell > 0) startInstallmentEdit(row, cell)
                            else startDetailEditOf(row)
                          }}
                        />
                      )
                    return (
                      <RowView
                        key={row.key}
                        row={row}
                        index={v.index}
                        top={item.index * ROW_HEIGHT}
                        open={expanded.has(row.key)}
                        active={v.index === cursor.row}
                        peek={peek === row.key}
                        onFold={() => {
                          if (mode === 'insert' && !commitCell(edit)) return
                          toggleDetails(v.index, false)
                        }}
                        installment={installmentOf(row) ?? null}
                        period={installmentPeriod(row, plans)}
                        history={beforeOpening(row, openings)}
                        movedTo={
                          shown.has(row.accountId)
                            ? null
                            : accountName(row.accountId)
                        }
                        layout={layout}
                        lastPlanned={
                          !!row.planned &&
                          !!rows.at(v.index + 1) &&
                          !rows[v.index + 1].planned
                        }
                        status={statuses[v.index]}
                        waits={
                          statuses[v.index] === 'clean'
                            ? waitingFor(row, ctx)
                            : null
                        }
                        onConfirm={
                          confirmOn.get(row.id) === row.key
                            ? () => {
                                if (mode === 'insert' && !commitCell(edit))
                                  return
                                if (mode === 'visual') endVisual()
                                setMode('normal')
                                setCursor((c) => ({ ...c, row: v.index }))
                                gridRef.current?.focus({ preventScroll: true })
                                void review([row])
                              }
                            : undefined
                        }
                        problem={problems.get(row.id)}
                        balance={balances[v.index]}
                        selected={
                          standard
                            ? ticked.has(row.id)
                            : selection !== null &&
                              v.index >= selection.from &&
                              v.index <= selection.to
                        }
                        ctx={ctx}
                        onTick={
                          standard
                            ? (how) => {
                                if (how.shift)
                                  tickRange(tickFrom.current, v.index)
                                else toggleTick(v.index)
                                gridRef.current?.focus({ preventScroll: true })
                              }
                            : undefined
                        }
                        onPick={(col, { enter, extend, toggle, x, y }) => {
                          if (standard) {
                            return standardPick(v.index, col, {
                              shift: extend,
                              toggle,
                              x,
                              y,
                            })
                          }
                          if (mode === 'insert' && !commitCell(edit)) return
                          // Shift-click selects from the cursor to the row.
                          if (extend) {
                            if (mode !== 'visual') setAnchor(cursor.row)
                            setMode('visual')
                            setCursor({ row: v.index, col })
                            gridRef.current?.focus({ preventScroll: true })
                            return
                          }
                          if (mode === 'visual') endVisual()
                          setMode('normal')
                          setCursor({ row: v.index, col })
                          if (splitting) {
                            gridRef.current?.focus({ preventScroll: true })
                            return
                          }
                          if (enter) startInsertAt(v.index, col)
                        }}
                      />
                    )
                  })}

                  {mode === 'insert' && current && (
                    <div
                      data-cell-editor
                      className="absolute z-30"
                      style={{
                        top: cursorTop,
                        left: atDetail
                          ? detailLefts[detailCell]
                          : layout.lefts[column],
                        width: atDetail
                          ? DETAIL_WIDTHS[detailCell]
                          : layout.widths[column],
                      }}
                    >
                      <CellEditor
                        inputRef={inputRef}
                        value={edit}
                        label={
                          atDetail && detailCell > 0
                            ? detailCell === 1
                              ? '期數'
                              : '年利率（%）'
                            : bulk
                              ? `${labels[column]}（選取的交易）`
                              : labels[column]
                        }
                        caretPoint={caretPoint}
                        numeric={
                          column === 'date'
                            ? 'date'
                            : column === 'outflow' || column === 'inflow'
                              ? 'amount'
                              : undefined
                        }
                        width={
                          atDetail
                            ? DETAIL_WIDTHS[detailCell]
                            : layout.widths[column]
                        }
                        options={feed.waiting ? [] : options}
                        pick={takenIndex(options)}
                        onChange={(value) => {
                          setEdit(value)
                          setPick(0)
                          setNavigated(false)
                        }}
                        calendar={
                          column === 'date' && !bulk
                            ? {
                                value:
                                  parseDate(edit, today, current.date) ?? '',
                                onPick: (iso) => {
                                  opened.current = null
                                  if (commitCell(iso)) setMode('normal')
                                },
                              }
                            : undefined
                        }
                        onKeyDown={(e) => {
                          if (standard) {
                            if (e.nativeEvent.isComposing) return
                            if (standardEditKey(e)) e.preventDefault()
                            return
                          }
                          feed.onInsertKeyDown(e, (n) =>
                            setEdit(
                              eraseBeforeCaret(inputRef.current, edit, n),
                            ),
                          )
                        }}
                        onChoose={(i) => {
                          opened.current = null
                          if (options[i].value === SPLIT) {
                            openSplit(cursor.row)
                            return
                          }
                          // A clicked suggestion is taken, as Enter takes it.
                          if (commitCell(options[i].value)) setMode('normal')
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent
            className="w-56"
            onCloseAutoFocus={(e) => {
              e.preventDefault()
              // Back to the grid, unless the item opened an editor.
              requestAnimationFrame(() => {
                if (document.activeElement === document.body)
                  gridRef.current?.focus({ preventScroll: true })
              })
            }}
          >
            {lineMenu()}
          </ContextMenuContent>
        </ContextMenu>
      </div>

      {splitRow && (
        <SplitEditor
          key={splitRow.key}
          row={splitRow}
          ctx={ctx}
          keymap={keymap}
          standard={standard}
          onClose={closeSplit}
          onMode={setSplitMode}
          onHelp={() => setHelp(true)}
        />
      )}

      <KeyHelp
        standard={standard}
        extra={registerStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
      />

      {/* The command line, under the buffer like Vim's. */}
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
        ) : line ? (
          <span
            role={line.tone === 'error' ? 'alert' : 'status'}
            className={cn(
              'truncate',
              line.tone === 'error'
                ? 'text-destructive'
                : 'text-muted-foreground',
            )}
          >
            {line.text}
          </span>
        ) : (
          // Only the basics; `?` lists every key.
          <Hints
            text={
              waitHint
                ? waitHint
                : standard
                  ? '點格子編輯 · Enter 下一列 · Tab 下一格 · Esc 取消 · 右鍵更多動作 · : 指令 · 改完自動儲存'
                  : selection
                    ? `已選 ${selection.to - selection.from + 1} 列 · ${
                        rows
                          .slice(selection.from, selection.to + 1)
                          .some((r) => waitingFor(r, ctx))
                          ? 'A 確認 · '
                          : ''
                      }d 刪除 · y 複製 · c 修改 · ? 快捷鍵`
                    : 'hjkl 移動 · i 編輯 · o 新增 · x 核對 · :w 儲存 · ? 快捷鍵'
            }
          />
        )}
      </div>
    </div>
  )
}

/** What a line that waits says of itself, on its mark and its button. */
const waitingTitles: Record<Waiting, string> = {
  account: '別人記的分帳，是你付的錢：選是哪個帳戶付的',
  shared: '別人記的分帳：沒問題就確認，也可以先改類別或備註',
  estimate: '排程用估計金額記的：金額對就確認，不對就直接改',
}

function RowView({
  row,
  index,
  top,
  open,
  active,
  peek,
  onFold,
  movedTo,
  installment,
  period,
  history,
  layout,
  status,
  waits,
  onConfirm,
  problem,
  balance,
  selected,
  ctx,
  onTick,
  onPick,
  lastPlanned,
}: {
  /** The last 預定 row, right above what is posted. */
  lastPlanned: boolean
  row: Row
  index: number
  /** Where the line is, details of the rows above counted (ADR-167). */
  top: number
  /** Whether its details are open under it. */
  open: boolean
  /** The cursor's row: its arrow shows, as under the mouse. */
  active: boolean
  /** K: its invoice numbers' popover is open. */
  peek: boolean
  onFold: () => void
  /** The account it was moved to, when that one is not on this page. */
  movedTo: string | null
  /** Its instalments, when the purchase was split (ADR-171). */
  installment: Installment | null
  /** Which period of a plan it is: the purchase, or one its schedule posted (ADR-175). */
  period: { n: number; of: number | null } | null
  /** Dated before its account's opening balance, which holds it (ADR-199). */
  history: boolean
  layout: Layout
  status: RowStatus
  /** What it waits for before it is confirmed (ADR-239); null for nothing. */
  waits: Waiting | null
  /** Its button's; absent on the line of the transaction without one. */
  onConfirm?: () => void
  problem: RowProblem | undefined
  balance: number
  selected: boolean
  ctx: Context
  /** Standard mode: the line's tick box was clicked. */
  onTick?: (how: { shift: boolean }) => void
  /**
   * A cell was clicked: `enter` on a double click, `extend` with Shift
   * held, `toggle` with Ctrl or ⌘; where, for the caret.
   */
  onPick: (
    col: number,
    how: {
      enter: boolean
      extend: boolean
      toggle: boolean
      x: number
      y: number
    },
  ) => void
}) {
  const marker = problem
    ? '!'
    : waits
      ? '?'
      : { clean: '', new: '+', changed: '~', deleted: '-' }[status]
  /** An untouched 預定 row (ADR-085): dimmed, not in the balance yet. */
  const planned = row.planned && status === 'clean'
  /** An estimated amount: a 預定 one, or one posted and not confirmed yet. */
  const estimate = (planned && row.planned?.estimate) || waits === 'estimate'
  const money = (value: number) =>
    `${estimate ? '~' : ''}${formatAmount(value, ctx.minorUnits)}`
  // One payment for several cards (ADR-249) reads as a payment for one does:
  // on the account the cards it paid, on a card the account it came from.
  const cards = cardsPaid(row, ctx)
  const from = row.transferTo ?? paidFrom(row, ctx)
  const transfer = (from ? ctx.accounts.get(from)?.name : undefined) ?? cards
  const mode = categoryMode(row, ctx)
  const category = row.splits
    ? row.splits
        .map((l) =>
          l.transferTo
            ? `@${ctx.accounts.get(l.transferTo)?.name ?? ''}`
            : l.categoryId
              ? (ctx.categories.get(l.categoryId)?.name ?? '')
              : '未分類',
        )
        .join('、')
    : row.locked === 'foreign'
      ? `在「${ctx.accounts.get(foreignAccount(row) ?? '')?.name ?? ''}」拆分`
      : isAdjustment(row)
        ? '餘額調整'
        : row.categoryId
          ? ctx.categories.get(row.categoryId)?.path
          : undefined
  // A long path is cut from the front, keeping the parts that tell it
  // apart, and shown whole in a tooltip.
  const categoryShown =
    category && !row.splits && row.locked !== 'foreign'
      ? fitPath(
          category,
          (t) => textWidth(t, 14) <= layout.widths.category - CELL_PADDING,
        )
      : category
  // Standard mode shows the text pointer where a click edits (ADR-155).
  const cell = cn(
    'flex items-center overflow-hidden px-2 whitespace-nowrap',
    onTick && 'cursor-text',
  )

  /** 確認, or asking for the account that paid (ADR-239). */
  const confirm = waits && onConfirm && (
    <button
      type="button"
      tabIndex={-1}
      title={waitingTitles[waits]}
      // The line's own click edits; this one only confirms.
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onClick={onConfirm}
      className="h-5 shrink-0 cursor-pointer rounded border border-kraft/60 bg-kraft/10 px-1.5 text-xs text-kraft-ink hover:bg-kraft/25"
    >
      {waits === 'account' ? '選付款帳戶' : '確認'}
    </button>
  )

  function content(c: Column, col: number): React.ReactNode {
    switch (c) {
      case 'date':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'font-mono')}
            // MM/DD whatever the year; the year is in the tooltip (ADR-168).
            title={fullDate(row.date)}
          >
            {formatDate(row.date)}
          </span>
        )
      case 'account':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'text-muted-foreground')}
            // A long name cut off is shown whole on hover.
            title={ctx.accounts.get(row.accountId)?.name}
          >
            {waits === 'account' && confirm ? (
              confirm
            ) : (
              <span className="truncate">
                {ctx.accounts.get(row.accountId)?.name ?? ''}
              </span>
            )}
          </span>
        )
      case 'payee':
        return (
          <span
            key={c}
            data-col={col}
            className={cell}
            title={
              transfer && row.payee && row.payee !== transfer
                ? `${transfer}・${row.payee}`
                : row.payee || cards || undefined
            }
          >
            {transfer ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <ArrowRightLeftIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{transfer}</span>
                {/* Who paid back in a group (ADR-162). */}
                {row.payee && row.payee !== transfer && (
                  // The account keeps its room; this gives way first.
                  <span className="min-w-0 shrink-[999] truncate text-muted-foreground">
                    ・{row.payee}
                  </span>
                )}
              </span>
            ) : (
              <span className="truncate">{row.payee}</span>
            )}
            {movedTo !== null && (
              <span
                className="ml-1.5 shrink-0 text-xs text-kraft-ink not-italic"
                title={`存檔後這筆交易會移到「${movedTo}」，不在這個帳戶的明細裡`}
              >
                → {movedTo}
              </span>
            )}
            {/* Its account is asked for in the account's own cell. */}
            {confirm &&
              !(waits === 'account' && layout.columns.includes('account')) && (
                <span className="ml-auto flex shrink-0 pl-1">{confirm}</span>
              )}
          </span>
        )
      case 'note':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'text-muted-foreground')}
            title={
              installment
                ? installmentText(installment, ctx.minorUnits)
                : undefined
            }
          >
            <span className="truncate">
              {row.note}
              {/* The plan after the note, which stays the row's own (ADR-173). */}
              {period && (
                <span className="text-kraft-ink/80">
                  {row.note && '・'}
                  分期 {period.n}/{period.of ?? '?'}
                  {installment?.total != null &&
                    `・總額 ${formatAmount(-installment.total, ctx.minorUnits)}`}
                </span>
              )}
            </span>
          </span>
        )
      case 'category':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(
              cell,
              (row.locked || mode === 'none' || history) &&
                'text-muted-foreground',
              isCardPayment(row, ctx) && 'text-kraft-ink',
              problem?.field === 'category' && 'text-destructive',
            )}
            title={
              history
                ? `${category ?? ''}：在期初餘額之前，已含在期初餘額裡，不從預算扣`
                : row.splits ||
                    row.locked === 'foreign' ||
                    categoryShown !== category
                  ? category
                  : undefined
            }
          >
            {(row.splits || row.locked === 'foreign') && (
              <SplitIcon className="mr-1.5 size-3.5 shrink-0 text-kraft-ink" />
            )}
            <span className="truncate">
              {(cards || (from && row.locked === 'foreign')
                ? '繳卡費'
                : categoryShown) ??
                (row.locked === 'opening'
                  ? '期初餘額'
                  : isCardPayment(row, ctx)
                    ? '繳卡費'
                    : mode === 'none'
                      ? '—'
                      : '')}
            </span>
          </span>
        )
      case 'outflow':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'amount justify-end')}
          >
            {row.amount < 0 ? money(-row.amount) : ''}
          </span>
        )
      case 'inflow':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'amount justify-end')}
          >
            {row.amount > 0 ? money(row.amount) : ''}
          </span>
        )
      case 'cleared':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(
              'flex items-center justify-center',
              onTick && 'cursor-pointer',
            )}
            title={
              { uncleared: '未核對', cleared: '已核對', reconciled: '已對帳' }[
                row.cleared
              ]
            }
          >
            {row.cleared === 'reconciled' ? (
              <LockIcon className="size-3.5 text-muted-foreground" />
            ) : row.cleared === 'cleared' ? (
              <CircleCheckIcon className="size-3.5 text-positive" />
            ) : (
              <CircleIcon className="size-3.5 text-muted-foreground/50" />
            )}
          </span>
        )
      case 'invoice': {
        return (
          <InvoiceCell
            key={c}
            col={col}
            className={cn(
              cell,
              'font-mono text-xs text-muted-foreground',
              problem?.field === 'invoice' && 'text-destructive',
            )}
            numbers={invoiceNumbers(invoiceOf(row) ?? '')}
            peek={peek}
          />
        )
      }
    }
  }

  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      aria-selected={selected || undefined}
      data-row-id={row.key}
      data-line={index}
      className={cn(
        'group/row absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
        onTick && selected && 'bg-kraft/15',
        row.deleted && 'text-muted-foreground line-through',
        // Italic leans past a cut-off text's box: room for its last glyph.
        planned && 'text-muted-foreground italic [&_.truncate]:pr-[0.2em]',
        // Above the line is still to come.
        lastPlanned && 'border-b-kraft/60',
      )}
      style={{
        top,
        height: ROW_HEIGHT,
        gridTemplateColumns: layout.template,
      }}
      onMouseDown={(e) => {
        // The right button opens the context menu where the line is.
        if (e.button !== 0) return
        const target = (e.target as HTMLElement).closest<HTMLElement>(
          '[data-col]',
        )
        if (!target) return
        e.preventDefault()
        onPick(Number(target.dataset.col), {
          enter: e.detail === 2,
          extend: e.shiftKey,
          toggle: e.ctrlKey || e.metaKey,
          x: e.clientX,
          y: e.clientY,
        })
      }}
    >
      <span
        className={cn(
          'flex items-center justify-center gap-1 font-mono text-xs',
          problem || status === 'deleted'
            ? 'text-destructive'
            : 'text-kraft-ink',
        )}
        title={
          problem?.message ??
          (planned
            ? `預定：${row.planned?.occurrence} 這一期，還沒入帳（:post 入帳、:skip 略過，或直接改）`
            : waits
              ? waitingTitles[waits]
              : undefined)
        }
      >
        {onTick && (
          <Checkbox
            aria-label="勾選"
            checked={selected}
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (e.button === 0) onTick({ shift: e.shiftKey })
            }}
            onClick={(e) => e.preventDefault()}
            onKeyDown={(e) => e.preventDefault()}
            tabIndex={-1}
          />
        )}
        {/* Fixed slots, so the arrow showing under the mouse moves nothing. */}
        <span className="flex w-3.5 shrink-0 justify-center">
          {planned && !problem ? (
            <CalendarClockIcon className="size-3.5 text-muted-foreground" />
          ) : (
            marker
          )}
        </span>
        <button
          type="button"
          tabIndex={-1}
          aria-label={open ? '收起帳戶和分期' : '展開帳戶和分期'}
          aria-expanded={open}
          onMouseDown={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (e.button === 0) onFold()
          }}
          className={cn(
            'w-3 shrink-0 text-muted-foreground hover:text-foreground',
            !open && !active && 'invisible group-hover/row:visible',
          )}
        >
          {open ? (
            <ChevronDownIcon className="size-3" />
          ) : (
            <ChevronRightIcon className="size-3" />
          )}
        </button>
      </span>
      {layout.columns.map((c, col) => content(c, col))}
      <span
        className={cn(
          cell,
          'amount justify-end text-muted-foreground',
          balance < 0 && 'amount-negative',
        )}
      >
        {row.planned ? '' : formatAmount(balance, ctx.minorUnits)}
      </span>
    </div>
  )
}

/**
 * A transaction's details, under its row (ADR-167): the account it is on,
 * which i (or a click) changes, :w then moving it there; and a purchase's
 * instalments (ADR-171, ADR-174): its periods and yearly rate, typed in
 * their cells.
 */
/**
 * The 發票 cell: the first number and how many more; every number in a
 * popover above it on hover, or opened with K (ADR-231).
 */
function InvoiceCell({
  col,
  className,
  numbers,
  peek,
}: {
  col: number
  className: string
  numbers: Array<string>
  peek: boolean
}) {
  const [hovered, setHovered] = useState(false)
  const shown = (
    <span data-col={col} className={className}>
      {/* The count of the others never gives way to the first number. */}
      <span className="truncate">{numbers[0] ?? ''}</span>
      {numbers.length > 1 && (
        <span className="ml-1 shrink-0 text-kraft-ink">
          +{numbers.length - 1}
        </span>
      )}
    </span>
  )
  if (numbers.length === 0) return shown
  return (
    <Tooltip
      open={peek || (hovered && numbers.length > 1)}
      onOpenChange={setHovered}
    >
      <TooltipTrigger asChild>{shown}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="py-2">
        <ul className="font-mono leading-relaxed">
          {numbers.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  )
}

function DetailRow({
  row,
  top,
  lefts,
  ctx,
  installment,
  blocked,
  onPick,
}: {
  row: Row
  top: number
  /** Where each cell's value starts: the account, the instalments. */
  lefts: Array<number>
  ctx: Context
  /** Its instalments, when it was split. */
  installment: Installment | null
  /** Why it cannot be split, when it cannot. */
  blocked: string | null
  /** A cell clicked: `enter` on a double click. */
  onPick: (cell: number, enter: boolean) => void
}) {
  // What the user paid of a shared expense is asked its account here
  // (ADR-239), the friend's or group's own being theirs to keep.
  const payment = paymentOf(row, ctx)
  const now =
    ctx.accounts.get((payment ? payment.accountId : row.accountId) ?? '')
      ?.name ?? '還沒選'
  const was = row.base?.entries.some((e) => e.accountId === row.accountId)
  const from = row.key.split(':').at(-1)
  const before =
    row.base && !was && from ? ctx.accounts.get(from)?.name : undefined
  const label = (text: string, left: number) => (
    <span
      className="absolute inset-y-0 flex items-center text-xs text-muted-foreground"
      style={{ left: left - 56 }}
    >
      {text}
    </span>
  )
  return (
    <div
      role="row"
      data-detail-of={row.key}
      className="absolute inset-x-0 border-b border-rule/30 text-sm leading-normal"
      style={{ top, height: ROW_HEIGHT }}
      onMouseDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        const x = e.clientX - e.currentTarget.getBoundingClientRect().left
        const cell = x >= lefts[2] - 56 ? 2 : x >= lefts[1] - 56 ? 1 : 0
        onPick(cell, e.detail === 2)
      }}
    >
      <span
        aria-hidden
        className="absolute inset-y-0 border-l-2 border-kraft/60"
        style={{ left: lefts[0] - 64 }}
      />
      {label(payment ? '付款帳戶' : '帳戶', lefts[0])}
      <span
        role="gridcell"
        className="absolute inset-y-0 flex cursor-text items-center gap-2 px-2"
        style={{ left: lefts[0], width: DETAIL_WIDTH }}
      >
        <span className="truncate">{now}</span>
        {before && (
          <span className="shrink-0 text-xs text-muted-foreground">
            原本：{before}
          </span>
        )}
      </span>
      {label('期數', lefts[1])}
      <span
        role="gridcell"
        className={cn(
          'absolute inset-y-0 flex items-center px-2 font-mono',
          (installment || !blocked) && 'cursor-text',
        )}
        style={{ left: lefts[1], width: DETAIL_WIDTHS[1] }}
        title={
          installment
            ? `${installmentText(installment, ctx.minorUnits)}；其餘的期數是排程「${installment.rule}」。改期數就重算，清空就取消分期；:w 才儲存`
            : (blocked ?? '不分期：打期數就分期')
        }
      >
        {/* A number, as any cell holds; — when there is none, as 年利率. */}
        {installment ? (
          <span>{installment.count ?? '?'}</span>
        ) : (
          <span className="font-sans text-muted-foreground">—</span>
        )}
      </span>
      {label('年利率', lefts[2])}
      <span
        role="gridcell"
        className={cn(
          'absolute inset-y-0 flex items-center px-2 font-mono',
          installment && 'cursor-text',
        )}
        style={{ left: lefts[2], width: DETAIL_WIDTHS[2] }}
        title={installment ? '改年利率就重算；0 是零利率' : '先填期數'}
      >
        {installment ? (
          <span>{installment.rate ?? 0}%</span>
        ) : (
          <span className="font-sans text-muted-foreground">—</span>
        )}
      </span>
    </div>
  )
}

/**
 * A split purchase's instalments, short (ADR-171, ADR-172): `12 期・總額
 * 12,000・年利率 6%`; the total and count are unknown for schedules made
 * before they were kept.
 */
function installmentText(i: Installment, minorUnits: number): string {
  const money = (n: number) => formatAmount(Math.abs(n), minorUnits)
  return [
    i.count ? `${i.count} 期` : '已分期',
    i.total !== null ? `總額 ${money(i.total)}` : `之後每期 ${money(i.each)}`,
    i.rate ? `年利率 ${i.rate}%` : null,
  ]
    .filter(Boolean)
    .join('・')
}
