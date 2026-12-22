import { ChevronDownIcon, ChevronRightIcon, LockIcon } from 'lucide-react'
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
  ContextMenuTrigger,
} from '#/components/ui/context-menu'
import { api } from '#/lib/api'
import { errorCodeMessage } from '#/lib/apiError'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { gridLayout } from '#/lib/grid-layout'
import { amountInputValue, formatAmount } from '#/lib/money'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import {
  findCategory,
  formatDate,
  fullDate,
  isoDate,
  openedDate,
  parseDate,
  parseTsv,
  rankCell,
  toTsv,
} from '#/lib/register'
import {
  balanceText,
  changedByText,
  currencyUnits,
  derivedSplitColumns,
  describeLine,
  effectOf,
  isBlankNewSplit,
  lineLocked,
  memberBalanceText,
  memberBalances,
  myShareOf,
  nameOf,
  needs,
  newSplitRow,
  rowFromExpense,
  settleUp,
  splitCellText,
  splitColumns,
  splitLabels,
  splitPatch,
  splitProblemColumn,
  splitProblemMessages,
  splitStatus,
  sumPatch,
  toSplitInput,
  totalOf,
  validateSplit,
} from '#/lib/split'
import {
  choiceOptions,
  choicePatch,
  choiceText,
  hasLines,
  memberLinesBetween,
  needsLines,
  owingOn,
  owingView,
  patchMemberLines,
  repaidLocked,
  repaidPatch,
  repaidText,
  repaidView,
  repaymentsOf,
  shownLines,
  splitCells,
  splitFooter,
  splitLineLocked,
  splitLinePatch,
  splitLineText,
  splitLineToggles,
  splitLines,
  splitsFromCells,
  withHidden,
} from '#/lib/split-lines'
import { plainWords, rebaseLines } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, friendKeys, friendStandard } from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import type { GridLayout } from '#/lib/grid-layout'
import type { Key, Keymap } from '#/lib/keymap'
import type { Context } from '#/lib/register'
import type {
  People,
  SharedExpense,
  SplitColumn,
  SplitProblem,
  SplitRow,
  SplitRowStatus,
} from '#/lib/split'
import type {
  LinePlace,
  OwingView,
  RepaidField,
  RepaidView,
  SplitFooterView,
  SplitLineField,
  SplitLineView,
  Tally,
} from '#/lib/split-lines'
import type { Suggestion } from '../register/cell-editor'

// The shared expenses with a friend (M12, ADR-106) or in a group (M13,
// ADR-115): a grid edited as the goals page is, saved with :w through the
// batch endpoint, which also writes the caller's side into their budget;
// drafts kept locally (ADR-043).

const ROW_HEIGHT = 32
// Room for the marker (or the scheduled icon) and the arrow, with a little
// space around them (ADR-227).
const GUTTER = 36
/** Standard mode's gutter: a tick box beside the marker (ADR-155). */
const STANDARD_GUTTER = 60
const widths: Record<SplitColumn, number> = {
  date: 72,
  payee: 128,
  description: 136,
  amount: 96,
  split: 160,
  mine: 88,
  balance: 96,
  category: 120,
  account: 144,
  note: 120,
}
const stretch: Partial<Record<SplitColumn, number>> = {
  payee: 0.2,
  description: 0.3,
  category: 0.15,
  account: 0.15,
  note: 0.2,
}
const amountColumns: ReadonlySet<SplitColumn> = new Set([
  'amount',
  'mine',
  'balance',
])

/** How narrow a column may get before the grid scrolls sideways. */
const narrowest: Partial<Record<SplitColumn, number>> = {
  date: 64,
  payee: 108,
  description: 104,
  amount: 80,
  split: 120,
  mine: 72,
  balance: 76,
  category: 104,
  account: 96,
  note: 68,
}

type Layout = GridLayout<SplitColumn>

const layoutOf = (room: number, gutter: number): Layout =>
  gridLayout({
    columns: splitColumns,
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

/** A left click on a cell, and the keys held. */
interface Click {
  /** A double click. */
  enter: boolean
  /** Shift held. */
  extend: boolean
  /** Ctrl or ⌘ held. */
  toggle: boolean
  x: number
  y: number
}

/** Whose expenses the grid edits. */
export type SplitScope =
  | { kind: 'friend'; friendId: string }
  | {
      kind: 'group'
      groupId: string
      archived: boolean
      /** The user is invited and has not answered (ADR-220): only reads. */
      invited?: boolean
    }

interface Props {
  scope: SplitScope
  people: People
  /** The budget's currency, which shared expenses are recorded in (ADR-041). */
  currency: string
  ctx: Context
  /** The expenses as last loaded, oldest first. */
  expenses: Array<SharedExpense>
  /** The budget's payees, offered in the 收付款對象 cell (ADR-162). */
  payees: Array<string>
  keymap: Keymap
  /** Fetches the expenses again. */
  reload: () => Promise<Array<SharedExpense>>
  onQuit: () => void
}

// 2: lines name members (M13). 3: settlements say what they repay (ADR-158).
const DRAFT_VERSION = 3

/** A member line's cells: its part and payment, what it paid back (ADR-158). */
type LineField = SplitLineField | RepaidField

function isRepaid(field: LineField): field is RepaidField {
  return field === 'repaid' || field === 'account' || field === 'date'
}

interface Draft {
  version: number
  rows: Array<SplitRow>
  order: Array<string>
}

function draftKey(scope: SplitScope): string {
  return scope.kind === 'friend'
    ? `factual:friend:${scope.friendId}`
    : `factual:group:${scope.groupId}`
}

function readDraft(key: string): Draft | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Draft>
    if (
      parsed.version !== DRAFT_VERSION ||
      !Array.isArray(parsed.rows) ||
      !Array.isArray(parsed.order)
    )
      return null
    // Lines drafted before expenses had a payee (ADR-162) have none.
    return {
      ...(parsed as Draft),
      rows: parsed.rows.map(
        (r: Omit<SplitRow, 'payee'> & { payee?: string }) => ({
          ...r,
          payee: r.payee ?? '',
        }),
      ),
    }
  } catch {
    return null
  }
}

function writeDraft(
  key: string,
  rows: Array<SplitRow> | null,
  people: People,
): void {
  try {
    if (!rows) localStorage.removeItem(key)
    else
      localStorage.setItem(
        key,
        JSON.stringify({
          version: DRAFT_VERSION,
          rows: rows.filter((r) => splitStatus(r, people) !== 'clean'),
          order: rows.map((r) => r.id),
        } satisfies Draft),
      )
  } catch {
    // Drafts are a convenience (ADR-043).
  }
}

/**
 * The saved expenses as lines, newest first (ADR-161): the server lists
 * them oldest first (by date, then as recorded).
 */
function savedRows(
  expenses: Array<SharedExpense>,
  people: People,
): Array<SplitRow> {
  return expenses.toReversed().map((x) => rowFromExpense(x, people))
}

function initialRows(
  expenses: Array<SharedExpense>,
  draft: Draft | null,
  people: People,
): Array<SplitRow> {
  const saved = savedRows(expenses, people)
  if (!draft) return saved
  const at = new Map(saved.map((r, i) => [r.id, i]))
  const fresh: Array<SplitRow> = []
  for (const d of draft.rows) {
    const i = at.get(d.id)
    // A new line is laid over its saved self once it has one (standard
    // mode saves as it goes, ADR-155, and it may have changed meanwhile).
    if (i === undefined) {
      if (!d.base) fresh.push(d)
      continue
    }
    saved[i] = { ...d, base: saved[i].base }
  }
  const place = new Map(draft.order.map((id, i) => [id, i]))
  return [...saved, ...fresh].toSorted(
    (a, b) =>
      (place.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (place.get(b.id) ?? Number.MAX_SAFE_INTEGER),
  )
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(friendKeys)

export function ExpenseGrid({
  scope,
  people,
  ctx,
  expenses,
  payees,
  keymap,
  reload,
  onQuit,
}: Props) {
  const key = draftKey(scope)
  const friendName = people.friend ? nameOf(people, people.friend) : null
  /** Why nothing can be changed (an archived group, an invite), or null. */
  const readOnly =
    scope.kind === 'group' && scope.invited
      ? '你還沒加入這個群組：回分帳頁 :accept 接受邀請後才能修改'
      : scope.kind === 'group' && scope.archived
        ? '群組已封存，取消封存後才能修改'
        : null
  const [room, setRoom] = useState(0)
  /**
   * Standard mode (ADR-155): a click edits, lines are ticked, a context
   * menu acts on them, and each change is saved as it is made.
   */
  const standard = useStandardMode()
  const layout = layoutOf(room, standard ? STANDARD_GUTTER : GUTTER)
  const columns = splitColumns
  /** Every line, the repayments shown on their expense's member lines included. */
  const [all, setAll] = useState<Array<SplitRow>>(() =>
    initialRows(expenses, readDraft(key), people),
  )
  /**
   * The grid's lines: a repayment typed on an expense's member line is
   * shown there, not as a line of its own (ADR-160).
   */
  const rows = shownLines(all)
  // The newest expense is the first line (ADR-161).
  const [cursor, setCursor] = useState({ row: 0, col: 0 })
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(() =>
    readDraft(key) ? { text: '已還原上次未儲存的變更', tone: 'info' } : null,
  )
  const [problems, setProblems] = useState<Map<string, SplitProblem>>(new Map())
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  /**
   * Where under the anchor's expense a selection started on a member line
   * began (-1: the expense's own line); null when it selects expenses.
   */
  const [anchorSub, setAnchorSub] = useState<number | null>(null)
  const [bulk, setBulk] = useState(false)
  const [help, setHelp] = useState(false)
  /** Expenses whose member lines are open under them (ADR-142). */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  /** The member line under the cursor's expense, or null on the expense itself. */
  const [sub, setSub] = useState<number | null>(null)
  /** The ticked lines, by id (standard mode). */
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  /** Where a click opened the cell editor, for its caret. */
  const [caretPoint, setCaretPoint] = useState<{
    x: number
    y: number
  } | null>(null)
  /** Standard mode: when the changes were last saved by themselves. */
  const [savedAt, setSavedAt] = useState<number | null>(null)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLElement>(null)
  const history = useRef<{
    undo: Array<Array<SplitRow>>
    redo: Array<Array<SplitRow>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const yanked = useRef<Array<SplitRow>>([])
  const lastChange = useRef<{ op: 'd' | 'p' | 'P'; lines: number } | null>(null)
  const lastVisual = useRef<{
    anchor: number
    anchorSub: number | null
    row: number
    sub: number | null
  } | null>(null)
  const opened = useRef<{ id: string; from: typeof cursor } | null>(null)
  /** The lines a command typed on ticked lines, or from the menu, acts on. */
  const commandIds = useRef<Array<string> | null>(null)
  /** The line a Shift-click ticks from. */
  const tickFrom = useRef(0)
  /** The changes the last automatic save tried, not tried again unchanged. */
  const tried = useRef('')
  /** The text the last copy put on the clipboard, to paste the lines themselves. */
  const copiedText = useRef('')
  /** The rows as they are now, for a save that ends later. */
  const latest = useRef(all)
  /** Expenses deleted on the server, whose ids cannot be saved again. */
  const gone = useRef(new Set<string>())

  const now = new Date()
  const today = isoDate(now)
  const allStates: Array<SplitRowStatus> = all.map((r) =>
    splitStatus(r, people),
  )
  const dirty = allStates.filter((s) => s !== 'clean').length
  /** Expenses whose repayments on their member lines are not saved. */
  const repaidDirty = new Set(
    all.flatMap((r, i) =>
      r.settles && allStates[i] !== 'clean' ? [r.settles] : [],
    ),
  )
  const states: Array<SplitRowStatus> = rows.map((r) => {
    const s = splitStatus(r, people)
    return s === 'clean' && repaidDirty.has(r.id) ? 'changed' : s
  })
  /** What each member still owes on each expense (還欠, ADR-163). */
  const owing = owingOn(all, people)
  const balance = all.reduce(
    (sum, r) => sum + (r.deleted ? 0 : (effectOf(r, people) ?? 0)),
    0,
  )
  const current = rows.at(cursor.row)
  const column = columns[cursor.col]
  const selection: Range | null =
    mode === 'visual' || (mode === 'insert' && bulk)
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
    const unsaved = all.some((r) => splitStatus(r, people) !== 'clean')
    writeDraft(key, unsaved ? all : null, people)
  }, [key, all, people])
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
    latest.current = all
  }, [all])
  const memberCount = people.members.length
  /** Whether an expense's member lines are shown: opened, and it has them. */
  const linesOpen = (row: SplitRow) =>
    expanded.has(row.id) && hasLines(row, people)
  /** The lines under an open expense: its members, then 合計 where parts add up (ADR-147). */
  const subCount = (row: SplitRow) =>
    memberCount + (splitFooter(row, people, ctx.minorUnits) ? 1 : 0)
  /** The member line the cursor is on, while its expense is open. */
  const subLine =
    sub !== null && current && linesOpen(current) && sub < subCount(current)
      ? sub
      : null
  /**
   * The member lines selected, when the selection started on one (ADR-161):
   * those from the anchor to the cursor, under the open expenses.
   */
  const memberSelection: Array<LinePlace> | null =
    selection && anchorSub !== null
      ? memberLinesBetween(
          { row: clamp(anchor), sub: anchorSub },
          { row: cursor.row, sub: subLine ?? -1 },
          memberCount,
          (index) => {
            const row = rows.at(index)
            return row !== undefined && linesOpen(row)
          },
        )
      : null
  /** Where each line starts, the open ones' member lines below them. */
  const tops: Array<number> = []
  let bottom = 0
  for (const r of rows) {
    tops.push(bottom)
    bottom += ROW_HEIGHT * (1 + (linesOpen(r) ? subCount(r) : 0))
  }
  const topOf = (index: number) => tops[index] ?? index * ROW_HEIGHT
  const cursorTop =
    topOf(cursor.row) + (subLine === null ? 0 : (subLine + 1) * ROW_HEIGHT)

  // The cursor's line kept in view, or the member line it is on.
  const scroll = useGridScroll(scrollRef, {
    line: cursor.row,
    target:
      subLine !== null && current
        ? `[data-row-id="${current.id}"][data-sub="${subLine}"]`
        : undefined,
  })

  // Standard mode saves as it goes (ADR-155): a change is saved as soon as
  // no cell is being typed in (the expense being typed in, its member lines
  // included, waits). The same changes are not tried twice.
  useEffect(() => {
    if (!standard || saving || mode === 'command' || readOnly) return
    const except = mode === 'insert' ? (current?.id ?? null) : null
    const waiting = all.filter(
      (r, i) => allStates[i] !== 'clean' && r.id !== except,
    )
    if (waiting.length === 0) return
    const signature = JSON.stringify([waiting, all.map((r) => r.id)])
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // ---------- buffer changes

  /** The shown lines changed, as one undo step; the hidden repayments kept. */
  function change(next: Array<SplitRow>) {
    changeAll(withHidden(next, all))
  }

  /** Every line changed, as one undo step. */
  function changeAll(next: Array<SplitRow>) {
    history.current.undo.push(all)
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    setAll(next)
  }

  function clearProblems(ids: Iterable<string>) {
    const rest = new Map(problems)
    let any = false
    for (const id of ids) any = rest.delete(id) || any
    if (any) setProblems(rest)
  }

  /** Changes rows by id as one undo step; returns how many changed. */
  function patchRows(
    ids: Array<string>,
    patchOf: (row: SplitRow) => Partial<SplitRow> | null,
  ): number {
    let next = all
    const changed: Array<string> = []
    for (const id of ids) {
      const i = next.findIndex((r) => r.id === id)
      if (i < 0) continue
      const patch = patchOf(next[i])
      if (!patch) continue
      const row = { ...next[i], ...patch }
      if (JSON.stringify(row) === JSON.stringify(next[i])) continue
      next = next.with(i, row)
      changed.push(id)
    }
    if (changed.length === 0) return 0
    changeAll(next)
    clearProblems(changed)
    return changed.length
  }

  /**
   * An undo or redo step laid over what is saved now (standard mode saved
   * as it went, rebaseLines). An expense deleted and saved since comes back
   * under a new id: the server keeps the deleted one's.
   */
  function rebase(step: Array<SplitRow>): Array<SplitRow> {
    return rebaseLines(step, all).map((r) =>
      !r.base && gone.current.has(r.id) ? { ...r, id: crypto.randomUUID() } : r,
    )
  }

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(all)
    const back = standard ? rebase(prev) : prev
    if (standard) say('已復原')
    setAll(back)
    setCursor((c) => ({ ...c, row: clamp(c.row, shownLines(back).length) }))
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(all)
    const forth = standard ? rebase(next) : next
    if (standard) say('已重做')
    setAll(forth)
    setCursor((c) => ({ ...c, row: clamp(c.row, shownLines(forth).length) }))
  }

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plainWords(text) : text, tone })
  }

  /** The Vim wording of a message, or standard mode's (ADR-155). */
  function tell(vim: string, plain: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plain : vim, tone })
  }

  /** Says why the lines cannot change, when they cannot. */
  function locked(): boolean {
    if (readOnly) say(readOnly, 'error')
    return readOnly !== null
  }

  /** Says why one of the lines may not be changed by the caller (ADR-128), when one may not. */
  function linesLocked(lines: Array<SplitRow>): boolean {
    for (const r of lines) {
      const reason = lineLocked(r, people)
      if (reason) {
        say(reason, 'error')
        return true
      }
    }
    return false
  }

  function clamp(row: number, length = rows.length) {
    return Math.max(0, Math.min(row, length - 1))
  }

  function moveTo(row: number, col: number) {
    if (clamp(row) !== cursor.row) setSub(null)
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, columns.length - 1)),
    })
  }

  function idsIn({ from, to }: Range): Array<string> {
    return rows.slice(from, to + 1).map((r) => r.id)
  }

  /** The lines of `ids`, in the grid's order. */
  function linesOf(ids: Array<string>): Array<SplitRow> {
    const set = new Set(ids)
    return rows.filter((r) => set.has(r.id))
  }

  /**
   * What an action acts on (ADR-154): the ticked lines (standard mode),
   * else the visual selection, else the cursor's line.
   */
  function targetIds(): Array<string> {
    if (standard && ticked.size > 0)
      return rows.filter((r) => ticked.has(r.id)).map((r) => r.id)
    if (selection) return idsIn(selection)
    return current ? [current.id] : []
  }

  // ---------- line commands

  /** The account a new line pays from: the cursor line's, or the first one on the budget. */
  function defaultAccount(): string | null {
    if (current?.accountId) return current.accountId
    return (
      [...ctx.accounts.values()].find((a) => a.onBudget && !a.closed)?.id ??
      null
    )
  }

  function insertRow(
    at: number,
    row: SplitRow,
    col: SplitColumn,
    hint: string,
  ) {
    const index = Math.max(0, Math.min(at, rows.length))
    change(rows.toSpliced(index, 0, row))
    opened.current = { id: row.id, from: cursor }
    setCursor({ row: index, col: columns.indexOf(col) })
    setEdit('')
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setCaretPoint(null)
    setMode('insert')
    say(hint)
  }

  function openRow(at: number) {
    if (locked()) return
    const row = newSplitRow(
      crypto.randomUUID(),
      // The cursor's date; today on the first line (ADR-226).
      openedDate(rows.at(cursor.row), at, today),
      defaultAccount(),
      current?.categoryId ?? null,
      people,
    )
    insertRow(
      at,
      row,
      'payee',
      '輸入收付款對象，例如：鼎泰豐；Tab 到說明（晚餐）、金額、誰付・怎麼分',
    )
  }

  /** i or Enter on the 合計 line: nothing to type; where to fix the total (ADR-147). */
  function footerAction(index: number) {
    const row = rows.at(index)
    const footer = row && splitFooter(row, people, ctx.minorUnits)
    if (footer?.fix == null) return say('合計是算出來的')
    const fix = formatAmount(footer.fix, ctx.minorUnits)
    tell(
      `合計是算出來的；要把金額改成 ${fix}，在這一筆的金額按 i 從清單選（或 :sum）`,
      `合計是算出來的；要把金額改成 ${fix}，點這一筆的金額從清單選（或 :sum）`,
    )
  }

  /** :sum: each expense's total set to what its parts add up to (ADR-146). */
  function sumLines(ids: Array<string>) {
    const lines = linesOf(ids).filter((r) => !r.deleted)
    if (locked() || lines.length === 0) return
    if (linesLocked(lines)) return
    if (lines.length === 1) {
      const [row] = lines
      const patch = sumPatch(row, people)
      if (typeof patch === 'string') return say(patch, 'error')
      if (patch.total === row.total) return say('金額已經是每個人填的總和')
      patchRows([row.id], () => patch)
      return say(
        `金額改成 ${formatAmount(patch.total ?? 0, ctx.minorUnits)}（u 可以復原）`,
      )
    }
    let error = ''
    const n = patchRows(
      lines.map((r) => r.id),
      (row) => {
        const patch = sumPatch(row, people)
        if (typeof patch !== 'string') return patch
        error ||= patch
        return null
      },
    )
    if (n === 0)
      return say(error || '金額已經是每個人填的總和', error ? 'error' : 'info')
    say(`${n} 筆分帳的金額改成每個人填的總和（u 可以復原）`)
  }

  /**
   * `:settle`: settlements for what is owed now: with a friend one for the
   * balance, in a group the transfers settleUp suggests.
   */
  function settle() {
    if (locked()) return
    const transfers = settleUp(memberBalances(all, people), people)
    if (transfers.length === 0) return say('目前已結清，不用還款')
    const money = (n: number) => formatAmount(n, ctx.minorUnits)
    const lines = transfers.map((t): SplitRow => ({
      ...newSplitRow(
        crypto.randomUUID(),
        today,
        defaultAccount(),
        null,
        people,
      ),
      description: '還款',
      total: t.amount,
      settlement: true,
      method: 'exact',
      payer: t.from,
      receiver: people.friend ? null : t.to,
    }))
    // Dated today, they go first (newest first, ADR-161).
    change([...lines, ...rows])
    const mine = lines.findIndex((l) => needs(l, people).account)
    setCursor({
      row: Math.max(0, mine),
      col: columns.indexOf(mine >= 0 ? 'account' : 'date'),
    })
    const said = transfers
      .map(
        (t) =>
          `${nameOf(people, t.from)}還${nameOf(people, t.to)} ${money(t.amount)}`,
      )
      .join('、')
    tell(
      `${said}：確認帳戶和日期後 :w 儲存`,
      `已加入還款：${said}（帳戶和日期可以再改）`,
    )
  }

  function dropOpened(): boolean {
    const o = opened.current
    opened.current = null
    if (!o || !current || current.id !== o.id || bulk) return false
    if (edit.trim() !== '' || current.base || current.description) return false
    if (current.payee) return false
    if (current.total || current.note) return false
    history.current.undo.pop()
    const next = rows.filter((r) => r.id !== o.id)
    setAll(withHidden(next, all))
    setCursor({ row: clamp(o.from.row, next.length), col: o.from.col })
    setMode('normal')
    say('已取消新增')
    return true
  }

  // ---------- operations on lines by id (ADR-154): the Vim keys and the
  // standard layer both call these

  /**
   * `dd`: saved lines are marked deleted until :w and kept for `p`, which
   * puts the same expense back rather than a copy beside it (ADR-161);
   * unsaved lines are removed. Lines already marked have the mark taken
   * off. False when nothing was done.
   */
  function deleteLines(ids: Array<string>): boolean {
    const targets = linesOf(ids)
    if (locked() || linesLocked(targets)) return false
    if (targets.length === 0) return false
    const restore = targets.every((t) => t.deleted)
    const chosen = new Set(targets.map((t) => t.id))
    setTicked(new Set())
    if (restore) {
      change(rows.map((r) => (chosen.has(r.id) ? { ...r, deleted: false } : r)))
      say(`已取消 ${chosen.size} 筆分帳的刪除標記`)
      return true
    }
    // Saved ones keep their id: `p` puts them back while they are marked.
    yanked.current = targets.map((r) => ({ ...r, deleted: false }))
    const first = rows.findIndex((r) => chosen.has(r.id))
    const next = rows.flatMap((r) =>
      !chosen.has(r.id) ? [r] : r.base ? [{ ...r, deleted: true }] : [],
    )
    change(next)
    setCursor((c) => ({ ...c, row: clamp(first, next.length) }))
    const marked = targets.filter((t) => t.base).length
    tell(
      marked > 0
        ? `已標記刪除 ${marked} 筆分帳（:w 儲存後才會刪除，帳本裡的交易也會一起刪掉），u 可以復原`
        : `已移除 ${targets.length} 筆未儲存的分帳，u 可以復原，p 可以貼回`,
      `已刪除 ${targets.length} 筆分帳（帳本裡的交易也會一起刪掉），Ctrl-Z 可以復原`,
    )
    return true
  }

  function deleteRange(range: Range) {
    if (deleteLines(idsIn(range)))
      lastChange.current = { op: 'd', lines: range.to - range.from + 1 }
  }

  /** Keeps copies of the lines for `p` (new expenses when pasted). */
  function yankLines(ids: Array<string>): Array<SplitRow> {
    const picked = linesOf(ids)
    if (picked.length === 0) return []
    yanked.current = picked.map((r) => ({ ...r, deleted: false, base: null }))
    say(`已複製 ${picked.length} 筆分帳（p 貼上）`)
    return picked
  }

  function yank(range: Range) {
    if (yankLines(idsIn(range)).length > 0)
      setCursor((c) => ({ ...c, row: range.from }))
  }

  /** Copies the lines to the clipboard as spreadsheet text, and keeps them. */
  function copyLines(ids: Array<string>, clipboard?: DataTransfer) {
    const picked = yankLines(ids)
    if (picked.length === 0) return
    const text = toTsv(splitCells(picked, people, ctx))
    copiedText.current = text
    if (clipboard) clipboard.setData('text/plain', text)
    else
      navigator.clipboard
        .writeText(text)
        .catch(() => say('無法寫入剪貼簿', 'error'))
  }

  /** Puts copies of the lines right after the last of them (Ctrl-D). */
  function duplicateLines(ids: Array<string>) {
    if (locked()) return
    const picked = linesOf(ids).filter((r) => !r.deleted)
    if (picked.length === 0) return say('沒有可以複製的分帳')
    const copies = picked.map((r) => ({
      ...r,
      id: crypto.randomUUID(),
      base: null,
      settles: null,
    }))
    const last = rows.indexOf(picked[picked.length - 1])
    change(rows.toSpliced(last + 1, 0, ...copies))
    setCursor((c) => ({ ...c, row: last + 1 }))
    setSub(null)
    setTicked(new Set())
    say(`已複製成 ${copies.length} 筆新的分帳（u 可以復原）`)
  }

  /**
   * Pastes spreadsheet lines as new expenses after the cursor's line
   * (`splitsFromCells`); the page's own copy pastes the lines themselves.
   */
  function pasteText(text: string) {
    if (text === copiedText.current && yanked.current.length > 0)
      return paste(true)
    if (locked()) return
    const { rows: made, problems: bad } = splitsFromCells(
      parseTsv(text),
      people,
      ctx,
      now,
      () =>
        newSplitRow(crypto.randomUUID(), today, defaultAccount(), null, people),
    )
    const note = bad.length
      ? `；第 ${bad.map((b) => b.line).join('、')} 行沒有貼上（${bad[0].message}）`
      : ''
    if (made.length === 0)
      return say(
        bad.length ? `沒有貼上${note.slice(1)}` : '剪貼簿裡沒有分帳',
        'error',
      )
    const index = rows.length === 0 ? 0 : cursor.row + 1
    change(rows.toSpliced(index, 0, ...made))
    setCursor((c) => ({ ...c, row: index }))
    setSub(null)
    say(
      `已貼上 ${made.length} 筆分帳${note}（u 可以復原）`,
      bad.length ? 'error' : 'info',
    )
  }

  /** 貼上 from the menu: the clipboard when it may be read, else the lines copied here. */
  async function pasteFromMenu() {
    try {
      pasteText(await navigator.clipboard.readText())
    } catch {
      paste(true)
    }
  }

  function paste(after: boolean) {
    if (locked()) return
    if (yanked.current.length === 0) {
      return tell(
        '還沒有複製任何分帳（yy，或 V 選取後按 y）',
        '還沒有複製任何分帳：先勾選或在一行上按右鍵複製',
      )
    }
    // An expense cut with dd and still marked deleted is put back as
    // itself, at the cursor (ADR-161); anything else becomes a new one.
    const marked = new Set(rows.filter((r) => r.deleted).map((r) => r.id))
    const back = new Set<string>()
    const lines = yanked.current.map((r) => {
      if (r.base && marked.has(r.id)) {
        back.add(r.id)
        return { ...r, deleted: false }
      }
      return {
        ...r,
        id: crypto.randomUUID(),
        base: null,
        deleted: false,
        settles: null,
      }
    })
    const at = rows.length === 0 ? 0 : cursor.row + (after ? 1 : 0)
    const index = at - rows.slice(0, at).filter((r) => back.has(r.id)).length
    const kept = rows.filter((r) => !back.has(r.id))
    const next = kept.toSpliced(index, 0, ...lines)
    change(next)
    setCursor((c) => ({ ...c, row: clamp(index, next.length) }))
    setSub(null)
    lastChange.current = { op: after ? 'p' : 'P', lines: 1 }
    if (back.size > 0) {
      // Put back once; pasting again makes copies.
      yanked.current = yanked.current.map((r) => ({ ...r, base: null }))
      tell(
        `已放回 ${back.size} 筆分帳，取消刪除標記（分帳依日期排列，:w 後回到日期的位置）`,
        `已放回 ${back.size} 筆分帳`,
      )
    } else if (lines.length > 1) say(`已貼上 ${lines.length} 筆分帳`)
  }

  function repeat() {
    const last = lastChange.current
    if (!last) return say('沒有可以重複的動作')
    if (last.op === 'd') {
      return deleteRange({ from: cursor.row, to: cursor.row + last.lines - 1 })
    }
    paste(last.op === 'p')
  }

  // ---------- visual mode

  /**
   * Starts selecting from line `from` to `to`; from a member line
   * (`fromSub`) it selects member lines rather than expenses (ADR-161).
   */
  function startVisual(from: number, to: number, fromSub: number | null) {
    if (rows.length === 0) return say('還沒有分帳，按 o 新增一筆')
    setAnchor(clamp(from))
    setAnchorSub(fromSub)
    if (clamp(to) !== cursor.row) setSub(null)
    setCursor((c) => ({ ...c, row: clamp(to) }))
    setMessage(null)
    setMode('visual')
  }

  function endVisual() {
    lastVisual.current = { anchor, anchorSub, row: cursor.row, sub: subLine }
    setBulk(false)
    setMode('normal')
  }

  /** The expense's and the member's ids of the selected member lines. */
  function selectedMembers(
    places: Array<LinePlace>,
  ): Array<{ id: string; member: string }> {
    return places.flatMap(({ row, sub: k }) => {
      const id = rows.at(row)?.id
      const member = people.members[k]?.id
      return id && member ? [{ id, member }] : []
    })
  }

  /** c on selected member lines: one value typed for all of them (ADR-161). */
  function changeMemberSelection(places: Array<LinePlace>) {
    if (locked()) return
    const field = lineField(column)
    if (!field)
      return say(
        '成員列能一次改「誰付・怎麼分」「金額」「還欠」「帳戶」「日期」欄',
        'error',
      )
    if (places.length === 0)
      return say(
        '沒有選到成員列：先展開分帳（za），再選取底下的成員列',
        'error',
      )
    setEdit('')
    setPick(0)
    setNavigated(false)
    setBulk(true)
    setMode('insert')
    say(
      `輸入的${splitLabels[column]}會套用到 ${places.length} 個成員列${
        field === 'part' && memberSelectionToggles(places)
          ? '（平分的輸入「分」或「不分」）'
          : ''
      }；Enter 套用，沒輸入就按 Esc 取消`,
    )
  }

  function memberSelectionToggles(places: Array<LinePlace>): boolean {
    return places.some(({ row }) => {
      const r = rows.at(row)
      return r !== undefined && splitLineToggles(r, 'part')
    })
  }

  /** The value typed for the selected member lines, kept on each that takes it. */
  function commitMemberBulk(places: Array<LinePlace>, text: string): boolean {
    const field = lineField(column)
    if (!field) return true
    const result = patchMemberLines(
      all,
      selectedMembers(places),
      field,
      text,
      people,
      ctx,
      () => ({
        id: crypto.randomUUID(),
        date: today,
        accountId: defaultAccount(),
      }),
    )
    if (result.error && result.changed.length === 0) {
      say(result.error, 'error')
      return false
    }
    if (result.changed.length > 0) {
      changeAll(result.rows)
      clearProblems(result.changed)
    }
    lastVisual.current = { anchor, anchorSub, row: cursor.row, sub: subLine }
    setBulk(false)
    const done = places.length - result.skipped
    say(
      `已修改 ${done} 個成員列的${splitLabels[column]}${
        result.skipped > 0 ? `，略過 ${result.skipped} 個` : ''
      }${result.error ? `（${result.error}）` : ''}${
        result.changed.length > 0 && !standard ? '；:w 儲存' : ''
      }`,
      result.error ? 'error' : 'info',
    )
    return true
  }

  function changeSelection(range: Range) {
    if (locked() || linesLocked(rows.slice(range.from, range.to + 1))) return
    if (derivedSplitColumns.has(column))
      return say('這一欄是算出來的，不能修改', 'error')
    const usable = rows
      .slice(range.from, range.to + 1)
      .filter((r) => !r.deleted)
    if (usable.length === 0) return say('選取的分帳都已標記刪除', 'error')
    setEdit('')
    setPick(0)
    setNavigated(false)
    setBulk(true)
    setMode('insert')
    say(
      `輸入的${splitLabels[column]}會套用到 ${usable.length} 筆分帳；Enter 套用，沒輸入就按 Esc 取消`,
    )
  }

  function commitBulk(text: string, cancelIfEmpty: boolean): boolean {
    if (!selection) return true
    if (cancelIfEmpty && text.trim() === '') {
      endVisual()
      say('沒有輸入，未修改任何分帳')
      return true
    }
    if (memberSelection) return commitMemberBulk(memberSelection, text)
    let error = ''
    let skipped = 0
    const changed = patchRows(idsIn(selection), (row) => {
      if (row.deleted) {
        skipped++
        return null
      }
      const patch = cellPatch(row, column, text)
      if (typeof patch === 'string') {
        error ||= patch
        skipped++
        return null
      }
      return patch
    })
    if (error && changed === 0) {
      say(error, 'error')
      return false
    }
    lastVisual.current = { anchor, anchorSub, row: cursor.row, sub: subLine }
    setBulk(false)
    setSub(null)
    setCursor((c) => ({ ...c, row: selection.from }))
    say(
      `已修改 ${changed} 筆分帳的${splitLabels[column]}${
        skipped > 0 ? `，略過 ${skipped} 筆` : ''
      }${error ? `（${error}）` : ''}`,
      error ? 'error' : 'info',
    )
    return true
  }

  // ---------- cells

  function editable(row: SplitRow, col: SplitColumn): string | null {
    if (row.deleted)
      return standard
        ? '這筆分帳已刪除，按 Ctrl-Z 復原'
        : '這筆分帳已標記刪除，按 u 復原或 dd 取消'
    if (col === 'mine') return '我的份是從金額和怎麼分算出來的'
    if (col === 'payee' && row.settlement)
      return '還款的收付款對象就是對方，交易會自動填上'
    if (col === 'balance')
      return row.settlement
        ? '還款沒有還欠：金額就是它還了多少'
        : '還欠是算出來的：這一筆還有多少沒還；展開看每個人，在成員列填已還'
    const need = needs(row, people)
    if (col === 'account' && !need.account)
      return row.settlement
        ? '這筆還款沒有經過我，不用填帳戶'
        : '我沒有付錢，不用填帳戶'
    if (col === 'category' && !need.category)
      return row.settlement ? '還款不用類別' : '我的份是 0，不用類別'
    return null
  }

  /**
   * Starts editing a cell: the line's own, or under it its member line
   * `member` (memberCount: the 合計 line); the cursor's by default.
   */
  function startInsertAt(
    index: number,
    colIndex: number,
    clear = false,
    member: number | null = index === cursor.row ? subLine : null,
  ) {
    if (locked()) return
    const row = rows.at(index)
    const col = columns[colIndex]
    if (!row)
      return tell('還沒有分帳，按 o 新增一筆', '還沒有分帳，按「新增分帳」')
    // Paying back is a settlement of its own: anyone may record it, also on
    // an expense they may not change (ADR-158).
    const field = lineField(col)
    const repaying =
      member !== null && member < memberCount && field && isRepaid(field)
    if (!repaying && linesLocked([row])) return
    if (member === memberCount) return footerAction(index)
    if (member !== null) return startLineEdit(row, member, col, clear)
    const reason = editable(row, col)
    if (reason) return say(reason, 'error')
    setEdit(clear ? '' : cellText(row, col))
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setMode('insert')
  }

  // ---------- member lines (ADR-142)

  /** za / zo / zc: opens or closes the member lines under the line. */
  function setOpen(row: SplitRow | undefined, open: boolean | 'toggle') {
    if (!row) return
    if (open !== false && !hasLines(row, people) && !linesOpen(row))
      return say(
        row.settlement
          ? '還款沒有成員列'
          : '這樣分不用逐人填；選「指定金額」「比例」或「份數」才有成員列',
      )
    const next = new Set(expanded)
    const want = open === 'toggle' ? !next.has(row.id) : open
    if (want) next.add(row.id)
    else next.delete(row.id)
    setExpanded(next)
    if (!want) setSub(null)
  }

  /** j / k through the lines and the open member lines. */
  function stepLine(n: number) {
    const { row, sub: k } = lineAfter(n)
    setCursor((c) => ({ ...c, row }))
    setSub(k)
  }

  /** Where `n` lines down (up when negative) is, member lines counted. */
  function lineAfter(n: number): { row: number; sub: number | null } {
    let r = cursor.row
    let k = subLine
    const isOpen = (index: number) => {
      const row = rows.at(index)
      return row !== undefined && linesOpen(row)
    }
    const last = (index: number) => subCount(rows[index]) - 1
    for (let i = 0; i < Math.abs(n); i++) {
      if (n > 0) {
        if (k === null && isOpen(r)) k = 0
        else if (k !== null && k < last(r)) k++
        else if (r < rows.length - 1) {
          r++
          k = null
        }
      } else if (k !== null && k > 0) k--
      else if (k === 0) k = null
      else if (r > 0) {
        r--
        k = isOpen(r) ? last(r) : null
      }
    }
    return { row: r, sub: k }
  }

  /**
   * The member line's field under a column: 金額 is what they paid (several
   * paid, or a friend's parts), 誰付・怎麼分 their part, 還欠 what they have
   * paid back of it and 帳戶 that repayment's account (ADR-158).
   */
  function lineField(col: SplitColumn): LineField | null {
    if (col === 'amount') return 'paid'
    if (col === 'split') return 'part'
    if (col === 'balance') return 'repaid'
    if (col === 'account') return 'account'
    if (col === 'date') return 'date'
    return null
  }

  /** Why the caller may not change a member's repayment of the expense, or null. */
  function repaidBlocked(
    row: SplitRow,
    member: string,
    field: RepaidField,
  ): string | null {
    const reason = repaidLocked(row, all, people, member, field)
    if (reason) return reason
    const paid = repaymentsOf(all, row.id, member).at(0)
    return paid ? lineLocked(paid, people) : null
  }

  /**
   * 已還 or its account typed on a member line (ADR-158): the repayment, a
   * settlement of its own, added at the end (dated today), changed, or
   * removed. False when what was typed cannot be kept.
   */
  function applyRepaid(
    row: SplitRow,
    member: string,
    field: RepaidField,
    text: string,
  ): boolean {
    const blocked = repaidBlocked(row, member, field)
    if (blocked) {
      say(blocked, 'error')
      return false
    }
    const result = repaidPatch(row, all, people, member, field, text, ctx, {
      id: crypto.randomUUID(),
      date: today,
      accountId: defaultAccount(),
    })
    if (typeof result === 'string') {
      say(result, 'error')
      return false
    }
    const money = (n: number | null) => formatAmount(n ?? 0, ctx.minorUnits)
    switch (result.kind) {
      case 'none':
        setMessage(null)
        return true
      case 'add': {
        changeAll([...all, result.row])
        const what = `${choiceText(result.row, people)} ${money(result.row.total)}`
        tell(
          `已加入還款：${what}（日期今天，在這一列的日期欄可以改）；:w 儲存`,
          `已加入還款：${what}（日期今天，在這一列的日期欄可以改）`,
        )
        return true
      }
      case 'update':
        patchRows([result.id], () => result.patch)
        setMessage(null)
        return true
      case 'remove': {
        const target = all.find((r) => r.id === result.id)
        if (!target) return true
        changeAll(
          target.base
            ? all.map((r) => (r.id === target.id ? { ...r, deleted: true } : r))
            : all.filter((r) => r.id !== target.id),
        )
        clearProblems([target.id])
        tell(
          target.base
            ? '已標記刪除這筆還款（:w 儲存後才會刪除），u 可以復原'
            : '已移除這筆還款，u 可以復原',
          '已刪除這筆還款，Ctrl-Z 可以復原',
        )
        return true
      }
    }
  }

  /** Starts editing a member line's cell (a switch is switched at once). */
  function startLineEdit(
    row: SplitRow,
    member: number,
    col: SplitColumn,
    clear: boolean,
  ) {
    const field = lineField(col)
    const id = people.members[member]?.id
    if (!field || !id)
      return say(
        '成員列能改「誰付・怎麼分」欄的分攤、「金額」欄的付了多少、「還欠」欄的已還、「帳戶」和「日期」欄的還款帳戶和日期',
        'error',
      )
    if (isRepaid(field)) {
      const blocked = repaidBlocked(row, id, field)
      if (blocked) return say(blocked, 'error')
      const left = owing.get(row.id)?.get(id)?.left ?? 0
      const text = repaidText(row, all, id, field, left, ctx)
      setEdit(clear ? '' : text)
      setPick(0)
      setNavigated(false)
      setBulk(false)
      setMode('insert')
      return
    }
    const reason = splitLineLocked(row, people, id, field)
    if (reason) return say(reason, 'error')
    if (splitLineToggles(row, field)) {
      const patch = splitLinePatch(row, people, id, field, '', ctx.minorUnits)
      if (typeof patch === 'string') return say(patch, 'error')
      patchRows([row.id], () => patch)
      return
    }
    setEdit(clear ? '' : splitLineText(row, people, id, field, ctx.minorUnits))
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setMode('insert')
  }

  /** A cell's value as the line's own cells take it: 誰付・怎麼分 from its list. */
  function cellPatch(
    row: SplitRow,
    col: SplitColumn,
    text: string,
  ): Partial<SplitRow> | string {
    if (col === 'split') return choicePatch(row, people, text)
    return splitPatch(col, text, ctx, now, row.date)
  }

  /** The text a cell starts with when edited. */
  function cellText(row: SplitRow, col: SplitColumn): string {
    if (col === 'split') return choiceText(row, people)
    // Dates are typed as the register types them: 12/07 this year.

    return splitCellText(row, col, ctx)
  }

  /**
   * Whether the cell being typed in is a member line's: the cursor's, or
   * every selected one's (ADR-161); a value for selected expenses is the
   * expenses' own, wherever the cursor is.
   */
  function onMemberCell(): boolean {
    return bulk ? memberSelection !== null : subLine !== null
  }

  function suggestions(): Array<Suggestion> {
    if (mode !== 'insert' || !current) return []
    // The cell's own text, while nothing has been typed over it: every
    // option is offered, that one first (rankCell).
    const member = subLine === null ? null : people.members[subLine]?.id
    const own = bulk
      ? null
      : subLine === null
        ? cellText(current, column)
        : member && column === 'account'
          ? repaidText(current, all, member, 'account', 0, ctx)
          : null
    const pickFrom = (list: Array<Suggestion>) =>
      rankCell(list, edit, own, (o) => o.value)
    // On a member line only a repayment's account is picked from a list.
    if (onMemberCell() && column !== 'account') return []
    switch (column) {
      case 'payee':
        // Typed freely; the budget's payees are offered (ADR-162).
        return pickFrom(payees.map((name) => ({ value: name, label: name })))
      case 'amount': {
        // The total the parts say, when the typed one is not it (ADR-147).
        const footer = splitFooter(current, people, ctx.minorUnits)
        if (footer?.fix == null) return []
        return pickFrom([
          {
            value: amountInputValue(footer.fix, ctx.minorUnits),
            label: formatAmount(footer.fix, ctx.minorUnits),
            hint:
              footer.fixFrom === 'paid'
                ? '每個人付的加起來'
                : '每個人的份加起來',
          },
        ])
      }
      case 'split':
        return pickFrom(
          choiceOptions(current, people).map((v) => ({ value: v, label: v })),
        )
      case 'category':
        return pickFrom(
          [...ctx.categories.values()]
            .filter((c) => !c.isSystem && !c.archived)
            .map((c) => ({
              value: c.path,
              label: c.path,
              hint: c.kind === 'income' ? '收入' : undefined,
            })),
        )
      case 'account':
        return pickFrom(
          [...ctx.accounts.values()]
            .filter((a) => a.onBudget && !a.closed)
            .map((a) => ({ value: a.name, label: a.name })),
        )
      default:
        return []
    }
  }

  function chosenText(): string {
    const options = suggestions()
    if (options.length === 0) return edit
    const highlighted = options[Math.min(pick, options.length - 1)].value
    if (navigated) return highlighted
    if (edit === '') return edit
    if (column === 'category') {
      return findCategory(edit, ctx.categories.values()) ? edit : highlighted
    }
    if (column === 'account') {
      return [...ctx.accounts.values()].some((a) => a.name === edit.trim())
        ? edit
        : highlighted
    }
    if (!onMemberCell() && column === 'split')
      return options.some((o) => o.value === edit.trim()) ? edit : highlighted
    return edit
  }

  function takenIndex(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    if (!navigated && edit === '') return -1
    const text = chosenText()
    const value =
      column === 'category'
        ? (findCategory(text, ctx.categories.values())?.path ?? text)
        : text
    return options.findIndex((o) => o.value === value)
  }

  function commitCell(text: string, cancelIfEmpty = false): SplitRow | null {
    if (!current) return null
    if (bulk) return commitBulk(text, cancelIfEmpty) ? current : null
    opened.current = null
    const member = subLine === null ? null : people.members[subLine]?.id
    const field = lineField(column)
    let patch: Partial<SplitRow> | string
    if (member && field) {
      if (isRepaid(field))
        return applyRepaid(current, member, field, text) ? current : null
      patch = splitLinePatch(
        current,
        people,
        member,
        field,
        text,
        ctx.minorUnits,
      )
    } else patch = cellPatch(current, column, text)
    if (typeof patch === 'string') {
      say(patch, 'error')
      return null
    }
    const next = { ...current, ...patch }
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      change(rows.with(cursor.row, next))
      clearProblems([current.id])
    }
    setMessage(null)
    // A split to fill in per member opens its member lines.
    if (subLine === null && column === 'split' && needsLines(next, people)) {
      setOpen(next, true)
      tell(
        '在底下每個人的那一列填上金額（za 收合）',
        '在底下每個人的那一列填上金額（點箭頭收合）',
      )
    }
    return next
  }

  /** Keeps the cell and goes on; false when what was typed cannot be kept. */
  function finishCell(move: 'stay' | 'next' | 'prev'): boolean {
    const row = commitCell(chosenText())
    if (!row) return false
    if (move === 'stay' || bulk || subLine !== null) {
      setMode('normal')
      return true
    }
    let col = cursor.col
    for (;;) {
      col += move === 'next' ? 1 : -1
      if (col < 0 || col >= columns.length) {
        setMode('normal')
        return true
      }
      if (!editable(row, columns[col])) break
    }
    setCursor((c) => ({ ...c, col }))
    setEdit(cellText(row, columns[col]))
    setCaretPoint(null)
    setPick(0)
    setNavigated(false)
    return true
  }

  // ---------- saving

  function messageFor(code: string, fallback: string): string {
    if (splitProblemMessages[code]) return splitProblemMessages[code]
    const known = errorCodeMessage(code)
    return known === '發生未知錯誤' ? fallback : known
  }

  /**
   * Saves the buffer (:w). Standard mode saves as it goes (ADR-155): it
   * leaves out `except`, the expense being typed in, and expenses with
   * problems (`held`: those the server reported last time), which wait
   * until they are fixed, as does anything changed meanwhile. The batch is
   * all or nothing, so expenses the server finds problems with are held
   * and the rest sent again, once.
   */
  async function save(
    except: string | null = null,
    held: Map<string, SplitProblem> = new Map(),
  ): Promise<boolean> {
    // New lines left blank are not saved, and leave the page (ADR-166);
    // the one being typed in stays.
    const pool = all.filter((r) => !isBlankNewSplit(r) || r.id === except)
    const poolStates = pool.map((r) => splitStatus(r, people))
    if (pool.length < all.length) {
      setAll(pool)
      latest.current = pool
      setCursor((c) => ({
        ...c,
        row: clamp(c.row, shownLines(pool).length),
      }))
    }
    const found = new Map<string, SplitProblem>(held)
    for (const [i, row] of pool.entries()) {
      if (row.id === except || found.has(row.id)) continue
      if (poolStates[i] === 'clean') continue
      const p = validateSplit(row, ctx, people)
      if (p) found.set(row.id, p)
    }
    if (found.size > 0) {
      reportProblems(found)
      if (!standard) return false
    }
    const holds = (id: string) => id === except || found.has(id)
    const unsaved = new Set(pool.filter((r) => !r.base).map((r) => r.id))
    const present = new Set(pool.map((r) => r.id))
    // A repayment waits for its expense while that is new and waits too;
    // one whose expense was removed unsaved repays nothing (ADR-158).
    const waits = (r: SplitRow) =>
      holds(r.id) ||
      (r.settles !== null && unsaved.has(r.settles) && holds(r.settles))
    const upserts = pool
      .filter(
        (r, i) =>
          !waits(r) && (poolStates[i] === 'new' || poolStates[i] === 'changed'),
      )
      .map((r) => {
        const input = toSplitInput(r, people)
        if (input.settles && !present.has(input.settles)) delete input.settles
        return input
      })
    const deletes = pool
      .filter((r) => !waits(r) && r.deleted && r.base)
      .map((r) => r.id)
    if (upserts.length === 0 && deletes.length === 0) {
      if (found.size > 0) return false
      if (!standard) say('沒有需要儲存的變更')
      return true
    }
    // What was sent, to tell it from what changed while it was out.
    const sent = new Map(
      pool
        .filter((r, i) => !waits(r) && poolStates[i] !== 'clean')
        .map((r) => [r.id, JSON.stringify(r)]),
    )
    setSaving(true)
    try {
      const body = { upserts, deletes }
      const { data, error, response } =
        scope.kind === 'friend'
          ? await api.POST('/friends/{friendId}/expenses/batch', {
              params: { path: { friendId: scope.friendId } },
              body,
            })
          : await api.POST('/groups/{groupId}/expenses/batch', {
              params: { path: { groupId: scope.groupId } },
              body,
            })
      if (response.status === 422 && error && 'errors' in error) {
        const fromServer = new Map<string, SplitProblem>()
        for (const p of error.errors) {
          fromServer.set(p.id, {
            field: splitProblemColumn(p.field),
            message: messageFor(p.code, p.message),
          })
        }
        // Standard mode: the others are sent again without them, once.
        if (standard && held.size === 0 && fromServer.size > 0)
          return await save(except, fromServer)
        return reportProblems(new Map([...found, ...fromServer]))
      }
      if (!data) {
        const code = 'code' in error ? String(error.code) : ''
        say(
          `${messageFor(code, '儲存失敗，請稍後再試')}；變更仍保留在草稿裡`,
          'error',
        )
        return false
      }
      for (const id of deletes) gone.current.add(id)
      const fresh = await reload()
      if (standard) {
        // Expenses still unsaved (the one typed in, those with problems,
        // and any changed meanwhile) are laid over what was saved, in the
        // page's order; undo keeps working (rebase).
        const lines = latest.current
        const left = lines.filter(
          (r) =>
            splitStatus(r, people) !== 'clean' &&
            sent.get(r.id) !== JSON.stringify(r) &&
            (!isBlankNewSplit(r) || r.id === except),
        )
        const next = initialRows(
          fresh,
          {
            version: DRAFT_VERSION,
            rows: left,
            order: lines.map((r) => r.id),
          },
          people,
        )
        setAll(next)
        setProblems(found)
        setCursor((c) => {
          const at = shownLines(lines)[c.row]?.id
          const shown = shownLines(next)
          const i = shown.findIndex((r) => r.id === at)
          return { ...c, row: i >= 0 ? i : clamp(c.row, shown.length) }
        })
        setSavedAt(Date.now())
        return true
      }
      const next = savedRows(fresh, people)
      writeDraft(key, null, people)
      history.current = { undo: [], redo: [] }
      setAll(next)
      setProblems(new Map())
      setCursor((c) => ({ ...c, row: clamp(c.row, shownLines(next).length) }))
      say(`已儲存：${data.upserted} 筆新增或修改，${data.deleted} 筆刪除`)
      return true
    } catch {
      say('無法連線至伺服器；變更仍保留在草稿裡', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  function reportProblems(found: Map<string, SplitProblem>): false {
    setProblems(found)
    const first = rows.findIndex((r) => problemOf(r, found))
    const p = rows.at(first) && problemOf(rows[first], found)
    // Standard mode saved by itself: the problem stays on its line, the
    // cursor where the user went.
    if (standard) {
      say(
        `${found.size} 筆分帳還沒儲存：${p?.message ?? ''}（改好就會儲存）`,
        'error',
      )
      return false
    }
    if (first >= 0) {
      const col = p?.field ? columns.indexOf(p.field) : -1
      setCursor({ row: first, col: col >= 0 ? col : cursor.col })
    }
    say(`${found.size} 筆分帳有問題，沒有儲存：${p?.message ?? ''}`, 'error')
    return false
  }

  /**
   * A line's problem, or one of the repayments shown on its member lines
   * (ADR-160), which have no line of their own to show it.
   */
  function problemOf(
    row: SplitRow,
    from: Map<string, SplitProblem> = problems,
  ): SplitProblem | undefined {
    const own = from.get(row.id)
    if (own) return own
    for (const r of all) {
      const p = r.settles === row.id ? from.get(r.id) : undefined
      if (p) return { field: null, message: `已還的還款：${p.message}` }
    }
    return undefined
  }

  function discard() {
    if (locked()) return
    const fresh = savedRows(expenses, people)
    writeDraft(key, null, people)
    changeAll(fresh)
    setProblems(new Map())
    setCursor((c) => ({ ...c, row: clamp(c.row, shownLines(fresh).length) }))
    say('已放棄所有未儲存的變更（u 可以復原）')
  }

  async function runCommand(raw: string) {
    const cmd = raw.trim()
    const ids = commandIds.current ?? (current ? [current.id] : [])
    commandIds.current = null
    setMode('normal')
    setCommand('')
    if (cmd === 'w') {
      await save()
    } else if (cmd === 'wq' || cmd === 'x') {
      if (await save()) onQuit()
    } else if (cmd === 'q') {
      if (dirty > 0)
        say(
          `還有 ${dirty} 筆分帳未儲存（:w 儲存，:q! 離開並保留草稿）`,
          'error',
        )
      else onQuit()
    } else if (cmd === 'q!') {
      onQuit()
    } else if (cmd === 'e!') {
      discard()
    } else if (cmd === 'settle') {
      settle()
    } else if (cmd === 'sum') {
      sumLines(ids)
    } else if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^\d+$/.test(cmd)) {
      moveTo(Number(cmd) - 1, cursor.col)
    } else if (cmd) {
      say(`不認得的指令：${cmd}`, 'error')
    }
  }

  // ---------- keys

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
    const counted = { from: cursor.row, to: cursor.row + count - 1 }

    if (p.op) {
      const op = p.op + k
      if (op === 'za') return done(() => setOpen(current, 'toggle'))
      if (op === 'zo') return done(() => setOpen(current, true))
      if (op === 'zc') return done(() => setOpen(current, false))
      if (op === 'dd') return done(() => deleteRange(counted))
      if (op === 'yy') return done(() => yank(counted))
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
      if (op === 'gv') {
        return done(() => {
          const last = lastVisual.current
          if (!last) return say('還沒有選取過（V 開始選取）')
          startVisual(last.anchor, last.row, last.anchorSub)
          setSub(last.sub)
        })
      }
      const dir = p.op === '<C-w>' ? windowDirection(k) : null
      if (dir) return done(() => movePane(dir, gridRef.current))
      pending.current = { count: '', op: '' }
      return true
    }

    switch (k) {
      case 'j':
      case '<Down>':
        return done(() => stepLine(count))
      case 'k':
      case '<Up>':
        return done(() => stepLine(-count))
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
          // Onto the line itself even when it is the cursor's own: the
          // member line it was on left the view.
          if (to !== null) {
            setSub(null)
            moveTo(to, cursor.col)
          }
        })
      case 'g':
      case 'z':
      case '<C-w>':
        pending.current = { count: p.count, op: k }
        return true
      case ':':
        return done(() => {
          if (visual) endVisual()
          setCommand('')
          setMode('command')
        })
      case '?':
        return done(() => setHelp(true))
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
        case 'o':
        case 'O':
          return done(() => {
            setAnchor(cursor.row)
            setCursor((c) => ({ ...c, row: anchor }))
            // Selecting member lines, the anchor's member line too.
            if (anchorSub === null) return setSub(null)
            setAnchorSub(subLine ?? -1)
            setSub(anchorSub < 0 ? null : anchorSub)
          })
        case 'd':
        case 'D':
        case 'X':
        case 'y':
        case 'Y':
          if (memberSelection)
            return done(() =>
              say(
                '成員列不能刪除或複製：要改就按 c（清空還欠就是移除已還）；要選分帳，從分帳那一列開始 V',
                'error',
              ),
            )
          return done(() => {
            endVisual()
            if (k === 'y' || k === 'Y') yank(range)
            else deleteRange(range)
          })
        case 'c':
        case 's':
          return done(() =>
            memberSelection
              ? changeMemberSelection(memberSelection)
              : changeSelection(range),
          )
        default:
          pending.current = { count: '', op: '' }
          return false
      }
    }

    switch (k) {
      case 'v':
      case 'V':
        // On a member line, member lines are selected (ADR-161).
        return done(() =>
          subLine !== null && subLine < memberCount
            ? startVisual(cursor.row, cursor.row, subLine)
            : startVisual(cursor.row, cursor.row + count - 1, null),
        )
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
      case '<CR>':
        finishCell('stay')
        return true
      case '<Esc>': {
        // A new line left blank stays, as in the register (ADR-149, ADR-166):
        // Ctrl-c drops it, :w leaves it out.
        opened.current = null
        if (commitCell(navigated ? chosenText() : edit, true)) setMode('normal')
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

  // ---------- standard mode (ADR-155): pointer and ordinary keys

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

  /** Keeps what is typed in the cell; false when it cannot be kept. */
  function leaveCell(): boolean {
    if (mode !== 'insert') return true
    if (!commitCell(chosenText())) return false
    setMode('normal')
    return true
  }

  /** Why a line's own cell cannot be edited, or null. */
  function cellLocked(row: SplitRow, col: SplitColumn): string | null {
    return readOnly ?? lineLocked(row, people) ?? editable(row, col)
  }

  /** A click on an expense's own cell. */
  function pickCell(index: number, col: number, click: Click) {
    if (standard) {
      if (!leaveCell()) return
      setSub(null)
      setCursor({ row: index, col })
      if (click.extend) return tickRange(tickFrom.current, index)
      if (click.toggle) return toggleTick(index)
      tickFrom.current = index
      // A click edits the cell at once, the caret where it was (the split
      // opens its list); a cell that cannot change only says why.
      const row = rows.at(index)
      const reason = row ? cellLocked(row, columns[col]) : null
      if (reason) return say(reason)
      setCaretPoint({ x: click.x, y: click.y })
      startInsertAt(index, col, false, null)
      return
    }
    if (mode === 'insert' && !commitCell(edit)) return
    if (click.extend) {
      if (mode !== 'visual') {
        setAnchor(cursor.row)
        setAnchorSub(null)
      }
      setMode('visual')
      setSub(null)
      setCursor({ row: index, col })
      gridRef.current?.focus({ preventScroll: true })
      return
    }
    if (mode === 'visual') endVisual()
    setMode('normal')
    setSub(null)
    setCursor({ row: index, col })
    if (click.enter) startInsertAt(index, col, false, null)
  }

  /** A click on a member line's cell (k: the member; memberCount: 合計). */
  function pickMember(index: number, k: number, col: number, click: Click) {
    const row = rows.at(index)
    if (!row) return
    if (standard) {
      if (!leaveCell()) return
      setCursor({ row: index, col })
      setSub(k)
      // The 合計 line says where to fix the total; a member's name is shown only.
      if (k === memberCount) return footerAction(index)
      if (!lineField(columns[col])) return
      setCaretPoint({ x: click.x, y: click.y })
      startInsertAt(index, col, false, k)
      return
    }
    if (mode === 'insert' && !commitCell(edit)) return
    // Shift-click from a member line selects member lines (ADR-161).
    if (click.extend && (mode === 'visual' || subLine !== null)) {
      if (mode !== 'visual') {
        setAnchor(cursor.row)
        setAnchorSub(subLine)
      }
      setMode('visual')
      setCursor({ row: index, col })
      setSub(k)
      gridRef.current?.focus({ preventScroll: true })
      return
    }
    if (mode === 'visual') endVisual()
    setMode('normal')
    setCursor({ row: index, col })
    setSub(k)
    if (!click.enter) return
    if (k === memberCount) footerAction(index)
    else startLineEdit(row, k, columns[col], false)
  }

  /** Starts editing the cursor's cell from the keyboard. */
  function editHere(first?: string) {
    setCaretPoint(null)
    startInsertAt(cursor.row, cursor.col, first !== undefined)
    if (first !== undefined) setEdit(first)
  }

  /** Delete on a member line: its cell emptied (a part or a payment). */
  function clearMemberCell() {
    const id = subLine === null ? null : people.members[subLine]?.id
    const field = lineField(column)
    if (!current || !id || !field || locked()) return
    if (isRepaid(field)) {
      if (field === 'repaid') applyRepaid(current, id, field, '')
      return
    }
    if (linesLocked([current])) return
    if (splitLineToggles(current, field)) return
    const patch = splitLinePatch(current, people, id, field, '', ctx.minorUnits)
    if (typeof patch === 'string') return say(patch, 'error')
    patchRows([current.id], () => patch)
  }

  /** Ordinary keys on the grid in standard mode; false leaves them to the browser. */
  function standardKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    const page = scroll.page()
    /** ↑ and ↓ go through the member lines too; with Shift they tick. */
    const step = (n: number) => {
      const to = lineAfter(n)
      if (e.shiftKey) tickRange(tickFrom.current, to.row)
      else tickFrom.current = to.row
      setCursor((c) => ({ ...c, row: to.row }))
      setSub(to.sub)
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
          void save()
          return true
        // Ctrl-C and Ctrl-V are the copy and paste events' (onCopy, onPaste).
        case 'd':
          duplicateLines(targetIds())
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
    if (e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
        step(1)
        return true
      case 'ArrowUp':
        step(-1)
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
      case 'Home':
        moveTo(cursor.row, 0)
        return true
      case 'End':
        moveTo(cursor.row, columns.length - 1)
        return true
      case 'PageDown':
        moveTo(cursor.row + page, cursor.col)
        return true
      case 'PageUp':
        moveTo(cursor.row - page, cursor.col)
        return true
      case 'Enter':
      case 'F2':
        editHere()
        return true
      case ' ':
        toggleTick(cursor.row)
        return true
      case 'Delete':
      case 'Backspace':
        // On a member line its cell is emptied; elsewhere the lines go.
        if (subLine !== null && ticked.size === 0) clearMemberCell()
        else deleteLines(targetIds())
        return true
      case 'Escape':
        setTicked(new Set())
        setMessage(null)
        return true
      case ':':
        // The command line stays in standard mode, on the ticked lines.
        commandIds.current = ticked.size > 0 ? targetIds() : null
        setCommand('')
        setMode('command')
        return true
    }
    // Typing a character edits the cell, starting with it.
    if ([...e.key].length === 1) {
      editHere(e.key)
      return true
    }
    return false
  }

  /**
   * After a cell is kept with Enter: the line below, the first member line
   * when the expense's lines are open (or were just opened to be filled),
   * past the 合計 line to the next expense.
   */
  function goBelow(row: SplitRow) {
    if (subLine === null) {
      const open =
        linesOpen(row) || (column === 'split' && needsLines(row, people))
      if (open && hasLines(row, people)) return setSub(0)
    } else if (subLine + 1 < memberCount) return setSub(subLine + 1)
    if (cursor.row + 1 < rows.length) moveTo(cursor.row + 1, cursor.col)
  }

  /** Keys in the cell editor in standard mode. */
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
        // In a list: its options; otherwise the line below or above.
        if (options.length > 0) return runInsert(down ? '<Down>' : '<Up>')
        if (finishCell('stay')) stepLine(down ? 1 : -1)
        return true
      }
      case 'Tab':
        // On a member line Tab keeps the cell and goes to the next one.
        if (subLine !== null) {
          if (finishCell('stay'))
            moveTo(cursor.row, cursor.col + (e.shiftKey ? -1 : 1))
          return true
        }
        finishCell(e.shiftKey ? 'prev' : 'next')
        return true
      // Enter keeps the cell and goes to the line below, as a spreadsheet.
      case 'Enter': {
        if (bulk) {
          finishCell('stay')
          return true
        }
        const row = commitCell(chosenText())
        if (!row) return true
        setMode('normal')
        goBelow(row)
        return true
      }
      // Esc gives the cell up.
      case 'Escape':
        return runInsert('<C-c>')
    }
    return false
  }

  /** The context menu opens on a line: on the ticked ones if it is one of them. */
  function onContextLine(e: React.MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-row-id]')
    const index = el ? rows.findIndex((r) => r.id === el.dataset.rowId) : -1
    if (index < 0) return
    if (mode === 'insert' && !leaveCell()) return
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
    const member = el?.dataset.sub
    setCursor((c) => ({ row: index, col: Number.isNaN(col) ? c.col : col }))
    setSub(member === undefined ? null : Number(member))
  }

  /** A `:` command from the menu, on what the menu acts on. */
  function menuCommand(name: string) {
    commandIds.current = targetIds()
    void runCommand(name)
  }

  /** The context menu's items, on what `targetIds()` names. */
  function lineMenu() {
    const ids = targetIds()
    const chosen = linesOf(ids)
    const n = chosen.length
    const live = chosen.filter((r) => !r.deleted)
    const one = n === 1 && !chosen[0].deleted ? chosen[0] : null
    const folds = one !== null && hasLines(one, people)
    const sums = live.some(
      (r) => splitFooter(r, people, ctx.minorUnits)?.fix != null,
    )
    // A menu action ends a visual selection, as its key would.
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') endVisual()
      void run()
    }
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    const count = n > 1 ? ` ${n} 筆` : ''
    return (
      <ContextMenuContent
        className="w-60"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (mode !== 'insert' && mode !== 'command')
            gridRef.current?.focus({ preventScroll: true })
        }}
      >
        <ContextMenuItem
          disabled={n === 0}
          onSelect={act(() => copyLines(ids))}
        >
          複製{count}
          {keys('yy', 'Ctrl-C')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={act(pasteFromMenu)}>
          貼上{keys('p', 'Ctrl-V')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={live.length === 0}
          onSelect={act(() => duplicateLines(ids))}
        >
          複製成新分帳{keys('yyp', 'Ctrl-D')}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={act(() => openRow(rows.length === 0 ? 0 : cursor.row + 1))}
        >
          新增分帳{keys('o')}
        </ContextMenuItem>
        {(folds || sums) && <ContextMenuSeparator />}
        {folds && (
          <ContextMenuItem onSelect={act(() => setOpen(one, 'toggle'))}>
            {linesOpen(one) ? '收合每個人的分攤' : '展開每個人的分攤'}
            {keys('za')}
          </ContextMenuItem>
        )}
        {sums && (
          <ContextMenuItem onSelect={act(() => menuCommand('sum'))}>
            金額改成每個人填的總和{keys(':sum')}
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={act(() => menuCommand('settle'))}>
          加入結清的還款{keys(':settle')}
        </ContextMenuItem>
        {n > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant={live.length === 0 ? 'default' : 'destructive'}
              onSelect={act(() => deleteLines(ids))}
            >
              {live.length === 0 ? '取消刪除' : '刪除'}
              {count}
              {keys('dd', 'Delete')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    )
  }

  const feed = useKeyFeed(keymap, 'friends', (k) => {
    if (mode === 'insert') return runInsert(k)
    if (mode === 'command') return runCommandKey(k)
    return runNormal(k)
  })

  // ---------- render

  const options = suggestions()
  const problem = current ? problemOf(current) : undefined
  const cursorLine =
    current && !current.deleted
      ? describeLine(current, people, ctx.minorUnits)
      : null
  const line =
    mode === 'command'
      ? null
      : (message ??
        (problem ? { text: problem.message, tone: 'error' as const } : null))

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {friendName ? (
        <p className="text-sm text-muted-foreground">
          {dirty > 0 ? '儲存後：' : '目前：'}
          <span
            className={cn(
              'amount',
              balance > 0
                ? 'text-positive'
                : balance < 0
                  ? 'text-destructive'
                  : 'text-foreground',
            )}
          >
            {balanceText(balance, friendName, ctx.minorUnits)}
          </span>
        </p>
      ) : (
        <GroupSummary
          rows={all}
          people={people}
          minorUnits={ctx.minorUnits}
          unsaved={dirty > 0}
          onSettle={() => {
            if (leaveCell()) menuCommand('settle')
          }}
        />
      )}
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          addLabel="新增分帳"
          onAdd={() => {
            if (leaveCell()) openRow(rows.length === 0 ? 0 : cursor.row + 1)
          }}
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="筆"
          actions={[
            { label: '複製', run: () => copyLines(targetIds()) },
            { label: '複製成新分帳', run: () => duplicateLines(targetIds()) },
            {
              label: '刪除',
              run: () => deleteLines(targetIds()),
              destructive: true,
            },
          ]}
          onUntick={() => setTicked(new Set())}
          savedAt={savedAt}
        />
      )}
      <div
        ref={gridRef}
        tabIndex={0}
        role="grid"
        aria-label="分帳"
        aria-rowcount={rows.length}
        data-pane="friends"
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
        onCopy={(e) => {
          if (!standard || e.target !== e.currentTarget) return
          e.preventDefault()
          copyLines(targetIds(), e.clipboardData)
        }}
        onPaste={(e) => {
          if (!standard || e.target !== e.currentTarget) return
          e.preventDefault()
          pasteText(e.clipboardData.getData('text/plain'))
        }}
        className="group flex min-h-0 flex-1 flex-col rounded-md border border-rule outline-none"
      >
        <ContextMenu modal={false}>
          <ContextMenuTrigger asChild>
            <div
              ref={scrollRef}
              className="min-h-0 flex-1 overflow-auto"
              onContextMenu={onContextLine}
              onMouseDown={(e) => {
                // Standard mode: a click beside the lines keeps what is typed.
                const target = e.target as HTMLElement
                if (
                  !standard ||
                  mode !== 'insert' ||
                  e.button !== 0 ||
                  target.closest('[data-row-id], [data-cell-editor]')
                )
                  return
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
                          rows.length > 0 && ticked.size === rows.length
                            ? true
                            : ticked.size > 0
                              ? 'indeterminate'
                              : false
                        }
                        onMouseDown={(e) => {
                          e.preventDefault()
                          if (e.button !== 0) return
                          setTicked(
                            ticked.size === rows.length
                              ? new Set()
                              : new Set(rows.map((r) => r.id)),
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
                  {columns.map((c) => (
                    <span
                      key={c}
                      role="columnheader"
                      className={cn(
                        'flex items-center px-2',
                        amountColumns.has(c) && 'justify-end',
                      )}
                    >
                      {splitLabels[c]}
                    </span>
                  ))}
                </div>

                {rows.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    {friendName
                      ? `還沒有和 ${friendName} 的分帳。`
                      : '這個群組還沒有分帳。'}
                    {standard ? (
                      '按「新增分帳」新增一筆'
                    ) : (
                      <>
                        按 <kbd className="font-mono text-foreground">o</kbd>{' '}
                        新增一筆
                      </>
                    )}
                    ，例如：晚餐 2400，我付的，平分。
                  </p>
                )}

                <div style={{ height: bottom }} className="relative">
                  {selection && !memberSelection && (
                    <div
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 border-l-2 border-kraft bg-kraft/15"
                      style={{
                        top: topOf(selection.from),
                        height:
                          (tops[selection.to + 1] ?? bottom) -
                          topOf(selection.from),
                      }}
                    />
                  )}
                  {memberSelection?.map(({ row, sub: k }) => (
                    <div
                      key={`${row}:${k}`}
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 border-l-2 border-kraft bg-kraft/15"
                      style={{
                        top: topOf(row) + (k + 1) * ROW_HEIGHT,
                        height: ROW_HEIGHT,
                      }}
                    />
                  ))}
                  {current && (
                    <>
                      <div
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 bg-accent/50"
                        style={{ top: cursorTop, height: ROW_HEIGHT }}
                      />
                      {mode !== 'insert' && (
                        <div
                          aria-hidden
                          className="pointer-events-none absolute z-10 border-2 border-kraft/40 group-focus:border-kraft"
                          style={{
                            top: cursorTop,
                            left: layout.lefts[column],
                            width: layout.widths[column],
                            height: ROW_HEIGHT,
                          }}
                        />
                      )}
                    </>
                  )}

                  {rows.map((row, index) =>
                    linesOpen(row)
                      ? splitLines(row, people, ctx.minorUnits).map((l, k) => (
                          <MemberLine
                            key={`${row.id}:${l.member}`}
                            rowId={row.id}
                            sub={k}
                            view={l}
                            repaid={repaidView(
                              row,
                              all,
                              people,
                              l.member,
                              owing.get(row.id)?.get(l.member),
                              ctx,
                            )}
                            top={topOf(index) + (k + 1) * ROW_HEIGHT}
                            layout={layout}
                            standard={standard}
                            onPick={(col, click) =>
                              pickMember(index, k, col, click)
                            }
                          />
                        ))
                      : null,
                  )}

                  {rows.map((row, index) => {
                    const footer = linesOpen(row)
                      ? splitFooter(row, people, ctx.minorUnits)
                      : null
                    return footer ? (
                      <FooterLine
                        key={`${row.id}:footer`}
                        rowId={row.id}
                        sub={memberCount}
                        view={footer}
                        top={topOf(index) + (memberCount + 1) * ROW_HEIGHT}
                        layout={layout}
                        onPick={(col, click) =>
                          pickMember(index, memberCount, col, click)
                        }
                      />
                    ) : null
                  })}

                  {rows.map((row, index) => (
                    <ExpenseLine
                      key={row.id}
                      row={row}
                      index={index}
                      top={topOf(index)}
                      open={linesOpen(row)}
                      active={index === cursor.row}
                      onToggle={() => {
                        if (!standard || leaveCell()) setOpen(row, 'toggle')
                      }}
                      layout={layout}
                      state={states[index]}
                      problem={problemOf(row)}
                      ctx={ctx}
                      people={people}
                      owing={owingView(row, owing, people, ctx.minorUnits)}
                      ticked={standard ? ticked.has(row.id) : null}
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
                        top: cursorTop,
                        left: layout.lefts[column],
                        width: layout.widths[column],
                      }}
                    >
                      <CellEditor
                        inputRef={inputRef}
                        value={edit}
                        label={
                          bulk && memberSelection
                            ? `${splitLabels[column]}（選取的成員列）`
                            : bulk && selection
                              ? `${splitLabels[column]}（選取的分帳）`
                              : splitLabels[column]
                        }
                        numeric={
                          column === 'date'
                            ? 'date'
                            : column === 'amount'
                              ? 'amount'
                              : undefined
                        }
                        width={layout.widths[column]}
                        options={feed.waiting ? [] : options}
                        pick={takenIndex(options)}
                        caretPoint={caretPoint}
                        onChange={(value) => {
                          setEdit(value)
                          setPick(0)
                          setNavigated(false)
                        }}
                        calendar={
                          column === 'date' && !bulk
                            ? {
                                value: parseDate(edit, now, current.date) ?? '',
                                onPick: (iso) => {
                                  opened.current = null
                                  if (commitCell(iso)) setMode('normal')
                                },
                              }
                            : undefined
                        }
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
                          opened.current = null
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
          {lineMenu()}
        </ContextMenu>
      </div>

      <KeyHelp
        standard={standard}
        extra={friendStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={friendKeys}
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
          <Hints
            text={
              memberSelection
                ? `已選 ${memberSelection.length} 個成員列 · c 這一欄一起改 · ? 快捷鍵`
                : selection
                  ? `已選 ${selection.to - selection.from + 1} 筆 · d 刪除 · y 複製 · c 修改 · ? 快捷鍵`
                  : mode === 'normal' && cursorLine
                    ? cursorLine
                    : standard
                      ? '點格子編輯 · Enter 下一列 · Tab 下一格 · 點箭頭看每個人的分攤 · 右鍵更多動作 · : 指令 · 改完自動儲存'
                      : 'hjkl 移動 · i 編輯 · o 新增 · :settle 結清 · :w 儲存 · ? 快捷鍵'
            }
          />
        )}
      </div>
    </div>
  )
}

/** A left click on a cell as the grid takes it. */
function clickOf(e: React.MouseEvent): Click {
  return {
    enter: e.detail === 2,
    extend: e.shiftKey,
    toggle: e.ctrlKey || e.metaKey,
    x: e.clientX,
    y: e.clientY,
  }
}

function ExpenseLine({
  row,
  index,
  top,
  open,
  active,
  onToggle,
  layout,
  state,
  problem,
  ctx,
  people,
  owing,
  ticked,
  onTick,
  onPick,
}: {
  row: SplitRow
  index: number
  /** Where it starts (open lines above it push it down). */
  top: number
  /** Its member lines are open under it. */
  open: boolean
  /** The cursor is on it: its arrow shows without the mouse. */
  active: boolean
  onToggle: () => void
  layout: Layout
  state: SplitRowStatus
  problem: SplitProblem | undefined
  ctx: Context
  people: People
  /** What is still owed on it (還欠, ADR-163). */
  owing: OwingView
  /** Standard mode's tick box: whether it is ticked; null in Vim mode. */
  ticked: boolean | null
  onTick: (shift: boolean) => void
  onPick: (col: number, click: Click) => void
}) {
  const marker = problem
    ? '!'
    : { clean: '', new: '+', changed: '~', deleted: '-' }[state]
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  const muted = 'text-muted-foreground'
  const money = (n: number | null) =>
    n === null ? '' : formatAmount(n, ctx.minorUnits)
  const mine = myShareOf(row, people)
  /** The total the parts say, when the typed one is not it (ADR-147). */
  const sumFix = splitFooter(row, people, ctx.minorUnits)?.fix ?? null
  const need = needs(row, people)

  function content(c: SplitColumn, col: number): React.ReactNode {
    const bad = problem?.field === c && 'text-destructive'
    switch (c) {
      case 'date':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'font-mono', bad)}
            title={fullDate(row.date)}
          >
            {formatDate(row.date)}
          </span>
        )
      case 'description':
        return (
          <span key={c} data-col={col} className={cn(cell, bad)}>
            <span className="truncate">{row.description}</span>
          </span>
        )
      case 'payee':
        return (
          <span key={c} data-col={col} className={cn(cell, bad)}>
            <span className="truncate">{row.payee}</span>
            {changedByText(row, people) && (
              <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                {changedByText(row, people)}
              </span>
            )}
            {lineLocked(row, people) && (
              <LockIcon
                aria-label={lineLocked(row, people) ?? undefined}
                className="ml-auto size-3 shrink-0 text-muted-foreground"
              />
            )}
          </span>
        )
      case 'amount':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'amount justify-end gap-1.5', bad)}
            title={
              row.foreign
                ? `${row.foreign.currency} ${formatAmount(row.foreign.amount, currencyUnits(row.foreign.currency))}`
                : undefined
            }
          >
            {row.foreign && (
              <span className="text-xs text-muted-foreground">
                {row.foreign.currency}
              </span>
            )}
            {sumFix !== null && (
              // The parts say another total: offered when 金額 is edited (ADR-147).
              <span
                className="text-xs text-destructive"
                title={`每個人填的加起來是 ${formatAmount(sumFix, ctx.minorUnits)}，和金額不同：${ticked === null ? '在金額按 i ' : '點金額'}從清單選，或 :sum`}
              >
                ≠
              </span>
            )}
            {row.total === null ? (
              // A group's 指定金額 with no total: its parts' sum (ADR-146).
              <span className={muted} title="每個人的份加起來">
                {money(totalOf(row, people))}
              </span>
            ) : (
              money(row.total)
            )}
          </span>
        )
      case 'split':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, row.settlement && 'text-kraft-ink', bad)}
          >
            <span className="truncate">{choiceText(row, people)}</span>
          </span>
        )
      case 'mine':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'amount justify-end', muted)}
          >
            {row.settlement || mine === null ? '' : money(mine)}
          </span>
        )
      case 'balance':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(
              cell,
              'amount justify-end',
              owing.settled
                ? 'text-positive'
                : row.settlement
                  ? muted
                  : 'text-foreground',
            )}
            title={owing.title || undefined}
          >
            {owing.text}
          </span>
        )
      case 'category':
        return (
          <span key={c} data-col={col} className={cn(cell, muted, bad)}>
            <span className="truncate">
              {!need.category
                ? '—'
                : row.categoryId
                  ? ctx.categories.get(row.categoryId)?.path
                  : ''}
            </span>
          </span>
        )
      case 'account':
        return (
          <span key={c} data-col={col} className={cn(cell, muted, bad)}>
            <span className="truncate">
              {!need.account
                ? '—'
                : row.accountId
                  ? ctx.accounts.get(row.accountId)?.name
                  : ''}
            </span>
          </span>
        )
      case 'note':
        return (
          <span key={c} data-col={col} className={cn(cell, muted)}>
            <span className="truncate">{row.note}</span>
          </span>
        )
    }
  }

  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      data-row-id={row.id}
      data-line={index}
      className={cn(
        'group/row absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
        row.deleted && 'text-muted-foreground line-through',
        ticked && 'bg-kraft/15',
        ticked !== null && 'cursor-text',
      )}
      style={{
        top,
        height: ROW_HEIGHT,
        gridTemplateColumns: layout.template,
      }}
      onMouseDown={(e) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>(
          '[data-col]',
        )
        if (!target) return
        e.preventDefault()
        // Right clicks are the context menu's.
        if (e.button !== 0) return
        onPick(Number(target.dataset.col), clickOf(e))
      }}
    >
      <span
        // The whole gutter ticks the line, not only its small box.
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
          'flex items-center justify-center gap-1 font-mono text-xs',
          problem || state === 'deleted'
            ? 'text-destructive'
            : 'text-kraft-ink',
          ticked !== null && 'cursor-pointer',
        )}
        title={problem?.message}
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
        {/* Fixed slots, so the arrow showing under the mouse moves nothing. */}
        <span className="flex w-3.5 shrink-0 justify-center">{marker}</span>
        {/* The mouse's za: the member lines under the line, where the register has its arrow. */}
        <button
          type="button"
          tabIndex={-1}
          aria-label={open ? '收合每個人的分攤' : '展開每個人的分攤'}
          aria-expanded={open}
          title={
            ticked === null
              ? open
                ? '收合（za）'
                : '展開每個人的分攤（za）'
              : open
                ? '收合'
                : '展開每個人的分攤'
          }
          className={cn(
            'w-3 shrink-0 text-muted-foreground hover:text-foreground',
            !open && !active && 'invisible group-hover/row:visible',
          )}
          onMouseDown={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (e.button === 0) onToggle()
          }}
        >
          {open ? (
            <ChevronDownIcon className="size-3" />
          ) : (
            <ChevronRightIcon className="size-3" />
          )}
        </button>
      </span>
      {splitColumns.map((c, col) => content(c, col))}
    </div>
  )
}

/**
 * A group's members with what each is owed or owes over the lines (saved or
 * not), and the transfers that would settle them (:settle adds them).
 */
function GroupSummary({
  rows,
  people,
  minorUnits,
  unsaved,
  onSettle,
}: {
  rows: Array<SplitRow>
  people: People
  minorUnits: number
  unsaved: boolean
  /** Adds the transfers suggested, as `:settle` does. */
  onSettle: () => void
}) {
  const balances = memberBalances(rows, people)
  const transfers = settleUp(balances, people)
  const money = (n: number) => formatAmount(n, minorUnits)
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        <span>{unsaved ? '儲存後：' : '目前：'}</span>
        {people.members.map((m) => {
          const b = balances.get(m.id) ?? 0
          return (
            <span key={m.id}>
              {m.name}{' '}
              <span
                className={cn(
                  'amount',
                  b > 0
                    ? 'text-positive'
                    : b < 0
                      ? 'text-destructive'
                      : 'text-foreground',
                )}
              >
                {memberBalanceText(b, minorUnits)}
              </span>
            </span>
          )
        })}
      </p>
      <p className="text-muted-foreground">
        {transfers.length === 0 ? (
          '大家都已結清'
        ) : (
          <>
            建議這樣還：
            {transfers.map((t, i) => (
              <span key={`${t.from}-${t.to}`}>
                {i > 0 && '、'}
                {nameOf(people, t.from)} → {nameOf(people, t.to)}{' '}
                <span className="amount text-foreground">
                  {money(t.amount)}
                </span>
              </span>
            ))}
            <button
              type="button"
              tabIndex={-1}
              title=":settle"
              // The grid keeps the keys.
              onMouseDown={(e) => e.preventDefault()}
              onClick={onSettle}
              className="ml-3 rounded-sm text-kraft-ink underline-offset-4 outline-none hover:underline focus-visible:underline"
            >
              加入這些還款
            </button>
          </>
        )}
      </p>
    </div>
  )
}

/**
 * A member's line under an open expense (ADR-142, ADR-144): their name,
 * their part (under 誰付・怎麼分), what they paid when several did or with
 * a friend where the parts are typed (under
 * 金額) and what their share comes to when it is not the part itself
 * (under 我的份).
 */
function MemberLine({
  rowId,
  sub,
  view,
  repaid,
  top,
  layout,
  standard,
  onPick,
}: {
  /** The expense it is under, and which of its lines it is. */
  rowId: string
  sub: number
  view: SplitLineView
  /** What the member has paid back of the expense (ADR-158). */
  repaid: RepaidView
  top: number
  layout: Layout
  standard: boolean
  onPick: (col: number, click: Click) => void
}) {
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  return (
    <div
      role="row"
      data-row-id={rowId}
      data-sub={sub}
      className={cn(
        'absolute inset-x-0 grid border-b border-rule/40 bg-muted/20 text-sm text-muted-foreground',
        standard && 'cursor-text',
      )}
      style={{ top, height: ROW_HEIGHT, gridTemplateColumns: layout.template }}
      onMouseDown={(e) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>(
          '[data-col]',
        )
        if (!target) return
        e.preventDefault()
        if (e.button !== 0) return
        onPick(Number(target.dataset.col), clickOf(e))
      }}
    >
      <span />
      {splitColumns.map((c, col) => (
        <span
          key={c}
          data-col={col}
          className={cn(
            cell,
            // The part from the left, under its title as the line's own
            // cell is; amounts from the right.
            c === 'split' && 'amount text-foreground',
            c === 'amount' && 'amount justify-end text-foreground',
            c === 'mine' && 'amount justify-end',
            c === 'balance' &&
              cn(
                'amount justify-end',
                repaid.settled ? 'text-positive' : 'text-foreground',
              ),
          )}
          title={c === 'balance' && repaid.title ? repaid.title : undefined}
        >
          {c === 'payee' ? (
            <span className="truncate pl-5">{view.name}</span>
          ) : c === 'amount' ? (
            view.showPaid &&
            (view.paid || (
              <span className="text-muted-foreground/50">{view.paidHint}</span>
            ))
          ) : c === 'split' ? (
            view.part || (
              <span className="text-muted-foreground/50">{view.partHint}</span>
            )
          ) : c === 'mine' ? (
            view.showShare && view.share
          ) : c === 'balance' ? (
            repaid.text
          ) : c === 'account' ? (
            <span className="truncate">{repaid.account}</span>
          ) : c === 'date' ? (
            <span className="truncate font-mono">{repaid.date}</span>
          ) : (
            ''
          )}
        </span>
      ))}
    </div>
  )
}

const tallyClass: Record<Exclude<Tally, null>, string> = {
  short: 'text-destructive',
  over: 'text-destructive',
  even: 'text-positive',
}

/**
 * The 合計 line under a group expense's member lines (ADR-147): what each
 * paid under 金額 and the parts under 誰付・怎麼分, against the total or
 * 100%. Shown only: a total the parts say is offered in the expense's own
 * 金額 cell.
 */
function FooterLine({
  rowId,
  sub,
  view,
  top,
  layout,
  onPick,
}: {
  /** The expense it is under, and which of its lines it is. */
  rowId: string
  sub: number
  view: SplitFooterView
  top: number
  layout: Layout
  onPick: (col: number, click: Click) => void
}) {
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  return (
    <div
      role="row"
      data-row-id={rowId}
      data-sub={sub}
      className="absolute inset-x-0 grid border-b border-rule/40 bg-muted/20 text-sm text-muted-foreground"
      style={{ top, height: ROW_HEIGHT, gridTemplateColumns: layout.template }}
      onMouseDown={(e) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>(
          '[data-col]',
        )
        if (!target) return
        e.preventDefault()
        if (e.button !== 0) return
        onPick(Number(target.dataset.col), clickOf(e))
      }}
    >
      <span />
      {splitColumns.map((c, col) => (
        <span
          key={c}
          data-col={col}
          title={
            c === 'amount'
              ? view.paidTitle || undefined
              : c === 'split'
                ? view.partTitle || undefined
                : undefined
          }
          className={cn(
            cell,
            c === 'amount' && 'amount justify-end',
            c === 'amount' && view.paidTally && tallyClass[view.paidTally],
            c === 'split' && 'amount',
            c === 'split' && view.partTally && tallyClass[view.partTally],
          )}
        >
          {c === 'payee' ? (
            <span className="truncate pl-5">合計</span>
          ) : c === 'amount' ? (
            view.paid
          ) : c === 'split' ? (
            view.part
          ) : (
            ''
          )}
        </span>
      ))}
    </div>
  )
}
