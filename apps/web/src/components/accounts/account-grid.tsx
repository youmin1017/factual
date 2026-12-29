import { useQueries } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDownIcon, ChevronRightIcon, LayersIcon } from 'lucide-react'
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
import { groupRuns, keepTogether } from '#/lib/account-groups'
import {
  accountCellText,
  accountCells,
  accountColumns,
  accountLabels,
  accountStatus,
  accountsFromCells,
  balanceLabel,
  balancePatch,
  cardOf,
  cardText,
  draftCard,
  kindLabel,
  kindOptions,
  kindPatch,
  limitGroupOf,
  lockedReason,
  newAccountRow,
  openingCellNumeric,
  openingCellPatch,
  openingCellText,
  openingLines,
  rowAvailable,
  rowFromAccount,
  toAccountInput,
  validateAccount,
} from '#/lib/accounts'
import { api } from '#/lib/api'
import { errorCodeMessage } from '#/lib/apiError'
import { loanQuery } from '#/lib/budget'
import {
  cardCellAlarm,
  cardCellLocked,
  cardCellNumeric,
  cardCellOptions,
  cardCellPatch,
  cardCellPlaceholder,
  cardCellText,
  cardLines,
  cardValuesOf,
  followGroup,
  limitGroups,
  newNameOptions,
} from '#/lib/card-lines'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { gridLayout } from '#/lib/grid-layout'
import { loanFieldValues } from '#/lib/loan'
import {
  addRate,
  loanCellLocked,
  loanCellNumeric,
  loanCellOptions,
  loanCellPatch,
  loanCellText,
  loanLines,
  removeRate,
} from '#/lib/loan-lines'
import { formatAmount, groupAmountText } from '#/lib/money'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import {
  categoryRefs,
  isoDate,
  parseDate,
  parseTsv,
  rankCell,
  toTsv,
} from '#/lib/register'
import { plainWords, rebaseLines } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, accountKeys, accountStandard } from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import { LoanPreviewLine, LoanTermsPlaceholder } from './loan-preview-line'
import type {
  Account,
  AccountColumn,
  AccountProblem,
  AccountRow,
  AccountRowStatus,
  OpeningCell,
} from '#/lib/accounts'
import type { Category } from '#/lib/budget'
import type { CardCell, CardRefs, CardValues } from '#/lib/card-lines'
import type { Option } from '#/lib/form'
import type { GridLayout } from '#/lib/grid-layout'
import type { Key, Keymap } from '#/lib/keymap'
import type { LoanFieldValues } from '#/lib/loan'
import type { LoanCell, LoanRefs } from '#/lib/loan-lines'
import type { Suggestion } from '../register/cell-editor'

// The accounts page (ADR-108): a grid edited as the goals page is, whose
// line order is the accounts' order; saved with :w through the batch
// endpoint, drafts kept locally (ADR-043). A new account's kind is picked
// from the completion list and its balance typed in its cell; the day of
// that balance and a new card's latest bill, a loan's terms and a card's
// settings are lines under the account's line (ADR-110, ADR-117, ADR-137).
// Cards sharing a limit stand together under a head, which is no line of
// their own, and are moved so (ADR-252, `src/lib/account-groups.ts`).

/**
 * A cell of the lines under an account: a loan's term, a card's setting or
 * where a new account starts.
 */
type DetailCell = LoanCell | CardCell | OpeningCell

function isOpening(cell: DetailCell): cell is OpeningCell {
  return 'opening' in cell
}

/** The columns a new line's cells are typed into. */
type TypedColumn = 'name' | 'kind' | 'balance'

/**
 * What the grid needs of the lines under an account, whichever they are:
 * the lines, how a cell shows and is edited, and the change a value makes.
 */
interface Details {
  lines: Array<{ cells: Array<DetailCell> }>
  text: (cell: DetailCell) => string
  /** What an empty cell says, muted. */
  placeholder: (cell: DetailCell) => string
  /** An amount (grouped as the user prefers, ADR-122), a number or a date, or text. */
  numeric: (cell: DetailCell) => 'amount' | 'number' | null
  options: (cell: DetailCell) => Array<Option> | null
  /** What a name no option has can be taken as (a new group), after them. */
  fresh?: (cell: DetailCell, text: string) => Array<Option>
  /** Whether a value is something wrong, shown in red. */
  alarm?: (cell: DetailCell) => boolean
  locked: (cell: DetailCell) => string | null
  /** The change to the account for a value ({} when it is as it was), or why not. */
  patch: (cell: DetailCell, text: string) => Partial<AccountRow> | string
}

const ROW_HEIGHT = 32
const GUTTER = 28
/** Standard mode's gutter: a tick box beside the marker (ADR-155). */
const STANDARD_GUTTER = 52
const widths: Record<AccountColumn, number> = {
  name: 180,
  kind: 80,
  onBudget: 88,
  balance: 120,
  cleared: 120,
  card: 120,
  status: 80,
}
const stretch: Partial<Record<AccountColumn, number>> = {
  name: 0.4,
  onBudget: 0.1,
  balance: 0.2,
  cleared: 0.15,
  card: 0.15,
}
const amountColumns: ReadonlySet<AccountColumn> = new Set([
  'balance',
  'cleared',
])

/** How narrow a column may get before the grid scrolls sideways. */
const narrowest: Partial<Record<AccountColumn, number>> = {
  name: 140,
  kind: 68,
  onBudget: 68,
  balance: 96,
  cleared: 96,
  card: 104,
  status: 68,
}

type Layout = GridLayout<AccountColumn>

const layoutOf = (room: number, gutter: number): Layout =>
  gridLayout({
    columns: accountColumns,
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

/** A line's state: its content, or only its place in the order. */
type LineState = AccountRowStatus | 'moved'

interface Props {
  budgetId: string
  minorUnits: number
  /** The accounts as last loaded, in their order (friend accounts left out). */
  accounts: Array<Account>
  keymap: Keymap
  /** Fetches the accounts again. */
  reload: () => Promise<Array<Account>>
  /** The budget's categories, for where a loan's payments are recorded. */
  categories: Array<Category>
  /** After :w saved loans' terms: the page checks them against the accounts. */
  onLoansSaved: (ids: Array<string>) => void
}

const DRAFT_VERSION = 1

interface Draft {
  version: number
  rows: Array<AccountRow>
  order: Array<string>
}

function draftKey(budgetId: string): string {
  return `factual:accounts:${budgetId}`
}

function readDraft(key: string): Draft | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Draft>
    return parsed.version === DRAFT_VERSION &&
      Array.isArray(parsed.rows) &&
      Array.isArray(parsed.order)
      ? (parsed as Draft)
      : null
  } catch {
    return null
  }
}

function writeDraft(
  key: string,
  rows: Array<AccountRow> | null,
  minorUnits: number,
): void {
  try {
    if (!rows) localStorage.removeItem(key)
    else
      localStorage.setItem(
        key,
        JSON.stringify({
          version: DRAFT_VERSION,
          rows: rows.filter((r) => accountStatus(r, minorUnits) !== 'clean'),
          order: rows.map((r) => r.id),
        } satisfies Draft),
      )
  } catch {
    // Drafts are a convenience (ADR-043).
  }
}

function initialRows(
  accounts: Array<Account>,
  draft: Draft | null,
  minorUnits: number,
): Array<AccountRow> {
  const saved = accounts.map(rowFromAccount)
  if (!draft) return saved
  const at = new Map(saved.map((r, i) => [r.id, i]))
  const fresh: Array<AccountRow> = []
  for (const d of draft.rows) {
    const i = at.get(d.id)
    // A new line is laid over its saved self once it has one (standard
    // mode saves as it goes, ADR-155, and it may have changed meanwhile).
    if (i === undefined) {
      // Drafts written before a card's opening bill (ADR-137) lack it.
      const old: Partial<AccountRow> = d
      if (!d.base)
        fresh.push({
          ...d,
          ...draftCard(d, d.card, minorUnits),
          openingBilled: old.openingBilled ?? 0,
        })
      continue
    }
    const { base, card } = saved[i]
    saved[i] = { ...d, ...draftCard(d, card, minorUnits), base }
  }
  const place = new Map(draft.order.map((id, i) => [id, i]))
  return keepTogether(
    [...fresh, ...saved].toSorted(
      (a, b) =>
        (place.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (place.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    ),
    limitGroupOf,
  )
}

/** Each line's place in the order: its index among the lines kept. */
function places(rows: Array<AccountRow>): Map<string, number> {
  return new Map(rows.filter((r) => !r.deleted).map((r, i) => [r.id, i]))
}

/** Where each saved account was in the order when loaded. */
function savedPlaces(accounts: Array<Account>): Map<string, number> {
  return new Map(accounts.map((a, i) => [a.id, i]))
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(accountKeys)

export function AccountGrid({
  budgetId,
  minorUnits,
  accounts,
  keymap,
  reload,
  categories,
  onLoansSaved,
}: Props) {
  const navigate = useNavigate()
  const key = draftKey(budgetId)
  const [room, setRoom] = useState(0)
  /**
   * Standard mode (ADR-155): a click edits, lines are ticked, a context
   * menu acts on them, and each change is saved as it is made.
   */
  const standard = useStandardMode()
  const gutter = standard ? STANDARD_GUTTER : GUTTER
  const layout = layoutOf(room, gutter)
  const columns = accountColumns
  const [loaded, setLoaded] = useState(accounts)
  const [rows, setRows] = useState<Array<AccountRow>>(() =>
    initialRows(accounts, readDraft(key), minorUnits),
  )
  const [cursor, setCursor] = useState({ row: 0, col: 0 })
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(() =>
    readDraft(key) ? { text: '已還原上次未儲存的變更', tone: 'info' } : null,
  )
  const [problems, setProblems] = useState<Map<string, AccountProblem>>(
    new Map(),
  )
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [help, setHelp] = useState(false)
  /** Lines whose details are shown under them (ADR-110). */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  /** The cursor on a line of a loan's terms, under the cursor's account. */
  const [sub, setSub] = useState<{ line: number; cell: number } | null>(null)
  /** Whether insert mode edits a line of the terms (not the name). */
  const [subEdit, setSubEdit] = useState(false)
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  /** The cell of the account's own line insert mode edits. */
  const [cellEdit, setCellEdit] = useState<TypedColumn>('name')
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
    undo: Array<Array<AccountRow>>
    redo: Array<Array<AccountRow>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const yanked = useRef<Array<AccountRow>>([])
  const lastChange = useRef<{ op: 'd' | 'p' | 'P'; lines: number } | null>(null)
  const lastVisual = useRef<{ anchor: number; row: number } | null>(null)
  /** The lines a command typed from visual mode, or on ticked lines, acts on. */
  const commandIds = useRef<Array<string> | null>(null)
  const opened = useRef<{ id: string; from: typeof cursor } | null>(null)
  /** The line a Shift-click ticks from. */
  const tickFrom = useRef(0)
  /** The changes the last automatic save tried, not tried again unchanged. */
  const tried = useRef('')
  /** The text the last copy put on the clipboard, to paste the lines themselves. */
  const copiedText = useRef('')
  /** The rows as they are now, for a save that ends later. */
  const latest = useRef(rows)

  const now = new Date()
  const today = isoDate(now)
  const order = places(rows)
  const was = savedPlaces(loaded)
  const states: Array<LineState> = rows.map((r) => {
    const s = accountStatus(r, minorUnits)
    return s === 'clean' && r.base && order.get(r.id) !== was.get(r.id)
      ? 'moved'
      : s
  })
  const dirty = states.filter((s) => s !== 'clean').length
  const current = rows.at(cursor.row)
  const column = columns[cursor.col]
  /** Where cards sharing a limit stand together (ADR-252). */
  const runs = groupRuns(rows, limitGroupOf)
  // The cursor's line, or the line under its account the cursor is on.
  const scroll = useGridScroll(scrollRef, {
    line: cursor.row,
    target:
      sub && current
        ? `[data-row-id="${CSS.escape(current.id)}"][data-detail="${sub.line}"]`
        : undefined,
    above: runs.get(cursor.row)?.from === cursor.row ? ROW_HEIGHT : 0,
  })
  const selection: Range | null =
    mode === 'visual'
      ? {
          from: clamp(Math.min(anchor, cursor.row)),
          to: clamp(Math.max(anchor, cursor.row)),
        }
      : null

  // The saved terms of the loans whose lines are open.
  const shownLoans = rows
    .filter((r) => r.base && r.kind === 'loan' && expanded.has(r.id))
    .map((r) => r.id)
  const savedLoans = useQueries({
    queries: shownLoans.map((id) => loanQuery(budgetId, id)),
  })
  const savedTerms = new Map(shownLoans.map((id, i) => [id, savedLoans[i]]))
  const refs: LoanRefs = {
    payers: new Map(
      rows
        .filter(
          (r) =>
            r.base &&
            !r.deleted &&
            !r.closed &&
            r.onBudget &&
            (r.kind === 'bank' || r.kind === 'cash'),
        )
        .map((r) => [r.id, r.name]),
    ),
    categories: new Map(
      [...categoryRefs(categories).values()]
        .filter((c) => c.kind === 'expense' && !c.isSystem && !c.archived)
        .toSorted((a, b) => a.path.localeCompare(b.path))
        .map((c) => [c.id, c.path]),
    ),
    minorUnits,
  }

  /** A loan's terms as the page has them: edited, saved, or none yet. */
  function loanOf(row: AccountRow): LoanFieldValues | null {
    if (row.loan) return row.loan
    if (!row.base) return loanFieldValues(null, minorUnits, today)
    const q = savedTerms.get(row.id)
    if (!q?.isSuccess) return null
    return loanFieldValues(q.data?.terms ?? null, minorUnits, today)
  }

  /** A card's settings as the page has them: edited or saved. */
  function cardValues(row: AccountRow): CardValues {
    return row.cardEdit ?? cardValuesOf(row.card, minorUnits)
  }

  // The groups of cards sharing a limit, as the page has them (ADR-248).
  const groups = limitGroups(
    rows
      .filter((r) => r.kind === 'credit_card' && !r.deleted && !r.closed)
      .map(cardValues),
  )

  function cardRefsOf(row: AccountRow): CardRefs {
    return {
      payers: refs.payers,
      groups,
      available: rowAvailable(row, rows, minorUnits),
      minorUnits,
    }
  }

  /**
   * The lines under an account and how they are edited: its own (a loan's
   * terms, a card's settings), then where a new account starts; null for
   * accounts without any (or terms not read yet).
   */
  function detailsFor(row: AccountRow): Details | null {
    const own = ownDetails(row)
    const opening = openingLines(row)
    if (opening.length === 0) return own
    if (row.kind === 'loan' && !own) return null
    const mine = (c: DetailCell) => c as OpeningCell
    return {
      lines: [...(own?.lines ?? []), ...opening],
      text: (c) =>
        isOpening(c)
          ? openingCellText(row, c, minorUnits)
          : (own?.text(c) ?? ''),
      placeholder: (c) =>
        isOpening(c)
          ? mine(c).key === 'openingDate'
            ? ''
            : '0'
          : (own?.placeholder(c) ?? ''),
      numeric: (c) =>
        isOpening(c) ? openingCellNumeric(c) : (own?.numeric(c) ?? null),
      options: (c) => (isOpening(c) ? null : (own?.options(c) ?? null)),
      fresh: (c, text) => (isOpening(c) ? [] : (own?.fresh?.(c, text) ?? [])),
      alarm: (c) => !isOpening(c) && (own?.alarm?.(c) ?? false),
      locked: (c) => (isOpening(c) ? null : (own?.locked(c) ?? null)),
      patch: (c, text) => {
        if (!isOpening(c)) return own ? own.patch(c, text) : {}
        const patch = openingCellPatch(row, c, text, minorUnits, now)
        if (typeof patch === 'string') return patch
        const same = (Object.keys(patch) as Array<keyof AccountRow>).every(
          (k) => patch[k] === row[k],
        )
        return same ? {} : patch
      },
    }
  }

  /** A loan's terms or a card's settings, as `detailsFor` gives them. */
  function ownDetails(row: AccountRow): Details | null {
    if (row.kind === 'loan') {
      const v = loanOf(row)
      if (!v) return null
      const cell = (c: DetailCell) => c as LoanCell
      return {
        lines: loanLines(v),
        text: (c) => loanCellText(v, cell(c), refs),
        placeholder: () => '',
        numeric: (c) => loanCellNumeric(cell(c)),
        options: (c) => loanCellOptions(cell(c), refs),
        locked: (c) => loanCellLocked(cell(c)),
        patch: (c, text) => {
          const next = loanCellPatch(v, cell(c), text, refs, now)
          if (typeof next === 'string') return next
          // Taking a value unchanged leaves the terms as they were (saved).
          return JSON.stringify(next) === JSON.stringify(v)
            ? {}
            : { loan: next }
        },
      }
    }
    if (row.kind === 'credit_card') {
      const v = cardValues(row)
      const cardRefs = cardRefsOf(row)
      const cell = (c: DetailCell) => c as CardCell
      return {
        lines: cardLines(v),
        text: (c) => cardCellText(v, cell(c), cardRefs),
        placeholder: (c) => cardCellPlaceholder(v, cell(c), cardRefs),
        numeric: (c) => cardCellNumeric(cell(c)),
        options: (c) => cardCellOptions(cell(c), cardRefs),
        fresh: (c, text) =>
          cell(c).key === 'group' ? newNameOptions(v, text, groups) : [],
        alarm: (c) => cardCellAlarm(cell(c), cardRefs),
        locked: (c) => cardCellLocked(cell(c)),
        patch: (c, text) => {
          const next = cardCellPatch(v, cell(c), text, cardRefs)
          if (typeof next === 'string') return next
          return JSON.stringify(next) === JSON.stringify(v)
            ? {}
            : { cardEdit: next }
        },
      }
    }
    return null
  }

  /** Whether a line has lines under it: a loan, a card, or an account not saved yet. */
  function foldable(row: AccountRow): boolean {
    return row.kind === 'loan' || row.kind === 'credit_card' || !row.base
  }

  /** The lines shown under an account: its details when they are open. */
  function detailLinesOf(row: AccountRow | undefined): Details['lines'] {
    if (!row || !expanded.has(row.id)) return []
    return detailsFor(row)?.lines ?? []
  }

  useEffect(() => {
    setEditorStatus({ mode, dirty, standard })
  }, [mode, dirty, standard])
  useEffect(() => () => setEditorStatus(null), [])
  useEffect(() => {
    writeDraft(key, dirty > 0 ? rows : null, minorUnits)
  }, [key, rows, dirty, minorUnits])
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
    latest.current = rows
  }, [rows])

  // Standard mode saves as it goes (ADR-155): a change, a new place in the
  // order included, is saved as soon as no cell is being typed in. The line
  // being typed in waits, and so does one whose lines underneath the cursor
  // is on, so a new loan or card is not saved half filled in (and a loan's
  // terms are saved, and checked against its account, once). The same
  // changes are not tried twice.
  useEffect(() => {
    if (!standard || saving || mode === 'command') return
    const except =
      current && (mode === 'insert' || sub !== null) ? current.id : null
    const { lines: waiting } = pendingRows((r) => r.id === except)
    if (waiting.length === 0) return
    const signature = JSON.stringify([waiting, rows.map((r) => r.id)])
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // ---------- buffer changes

  function change(next: Array<AccountRow>) {
    history.current.undo.push(rows)
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    setRows(next)
  }

  function clearProblems(ids: Iterable<string>) {
    const rest = new Map(problems)
    let any = false
    for (const id of ids) any = rest.delete(id) || any
    if (any) setProblems(rest)
  }

  function patchRows(
    ids: Array<string>,
    patchOf: (row: AccountRow) => Partial<AccountRow> | null,
  ): number {
    let next = rows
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
    change(next)
    clearProblems(changed)
    return changed.length
  }

  /**
   * An undo or redo step laid over what is saved now (standard mode saved
   * as it went), as `rebaseLines` lays it; an account deleted and saved
   * since that the step brings back is created again, so it needs the day
   * its (zero) balance starts, which a saved account's line does not keep.
   */
  function rebased(target: Array<AccountRow>): Array<AccountRow> {
    return rebaseLines(target, rows).map((r) =>
      r.base || r.openingDate ? r : { ...r, openingDate: today },
    )
  }

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(rows)
    // Standard mode saved as it went: the step is laid over what is saved.
    const back = standard ? rebased(prev) : prev
    if (standard) say('已復原')
    setRows(back)
    setCursor((c) => ({ ...c, row: clamp(c.row, back.length) }))
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(rows)
    const forth = standard ? rebased(next) : next
    if (standard) say('已重做')
    setRows(forth)
    setCursor((c) => ({ ...c, row: clamp(c.row, forth.length) }))
  }

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plainWords(text) : text, tone })
  }

  /** The Vim wording of a message, or standard mode's (ADR-155). */
  function tell(vim: string, plain: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plain : vim, tone })
  }

  /** A problem in the mode's words: standard mode has no deletion marks to take back. */
  function problemText(text: string): string {
    return standard ? plainWords(text).replace('（dd 取消刪除）', '') : text
  }

  function clamp(row: number, length = rows.length) {
    return Math.max(0, Math.min(row, length - 1))
  }

  function moveTo(row: number, col: number) {
    setSub(null)
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, columns.length - 1)),
    })
  }

  function idsIn({ from, to }: Range): Array<string> {
    return rows.slice(from, to + 1).map((r) => r.id)
  }

  /** The lines of `ids`, in the grid's order. */
  function linesOf(ids: Array<string>): Array<AccountRow> {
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

  /** Why a cell cannot be edited, in the mode's words; null when it can. */
  function lockedHere(row: AccountRow, col: AccountColumn): string | null {
    if (row.deleted && standard) return '這個帳戶已刪除，按 Ctrl-Z 復原'
    return lockedReason(row, col)
  }

  /** What the lines under an account are called. */
  function detailsName(row: AccountRow): string {
    return row.kind === 'loan'
      ? '貸款條件'
      : row.kind === 'credit_card'
        ? '帳單設定'
        : '餘額日期'
  }

  // ---------- line commands

  function openRow(at: number) {
    const row = newAccountRow(crypto.randomUUID(), today)
    const index = passGroup(Math.max(0, Math.min(at, rows.length)))
    change(rows.toSpliced(index, 0, row))
    opened.current = { id: row.id, from: cursor }
    setCursor({ row: index, col: columns.indexOf('name') })
    setCellEdit('name')
    setSub(null)
    setSubEdit(false)
    setEdit('')
    setPick(0)
    setNavigated(false)
    setCaretPoint(null)
    setMode('insert')
    say('輸入帳戶名稱，例如：台新活存；Tab 到類型和期初餘額')
  }

  /** A place for accounts of no group: after the group it is inside of. */
  function passGroup(at: number): number {
    const run = runs.get(at)
    return run && run.from < at ? run.to + 1 : at
  }

  function dropOpened(): boolean {
    const o = opened.current
    opened.current = null
    if (!o || !current || current.id !== o.id) return false
    if (edit.trim() !== '' || current.base || current.name) return false
    history.current.undo.pop()
    const next = rows.filter((r) => r.id !== o.id)
    setRows(next)
    setCursor({ row: clamp(o.from.row, next.length), col: o.from.col })
    setMode('normal')
    say('已取消新增')
    return true
  }

  // ---------- operations on lines by id (ADR-154): the Vim keys and the
  // standard layer both call these

  /**
   * `dd`: saved accounts go to the bottom marked deleted until :w and stay
   * in the register for `p`, which puts the same account back at the
   * cursor: `ddp` moves it one down, `ddkP` one up. Unsaved lines are
   * removed. `dd` on lines already marked takes the mark off. Standard
   * mode, which saves the deletion at once, leaves accounts with
   * transactions as they are and says so. False when nothing was done.
   */
  function deleteLines(ids: Array<string>): boolean {
    let targets = linesOf(ids)
    if (targets.length === 0) return false
    const restore = targets.every((t) => t.deleted)
    let refused = 0
    if (standard && !restore) {
      const kept = targets.filter((t) => t.deleted || !t.base?.hasActivity)
      refused = targets.length - kept.length
      if (kept.length === 0) {
        say('有交易的帳戶不能刪除，可以改成關閉（:close）', 'error')
        return false
      }
      targets = kept
    }
    const gone = new Set(targets.map((t) => t.id))
    setTicked(new Set())
    if (restore) {
      change(rows.map((r) => (gone.has(r.id) ? { ...r, deleted: false } : r)))
      say(`已取消 ${gone.size} 個帳戶的刪除標記`)
      return true
    }
    yanked.current = targets.map((r) => ({ ...r, deleted: false }))
    const first = rows.findIndex((r) => gone.has(r.id))
    const marked = targets
      .filter((t) => t.base)
      .map((t) => ({ ...t, deleted: true }))
    const next = [...rows.filter((r) => !gone.has(r.id)), ...marked]
    change(next)
    setSub(null)
    setCursor((c) => ({ ...c, row: clamp(first, next.length) }))
    const used = marked.filter((t) => t.base?.hasActivity).length
    tell(
      marked.length > 0
        ? `已標記刪除 ${marked.length} 個帳戶，移到最下面（:w 才刪除）；p 貼回別處就是調整順序，只是要搬的話用 Alt-j / Alt-k 比較快${
            used > 0 ? `。其中 ${used} 個有交易不能刪，請改用 :close` : ''
          }`
        : `已移除 ${targets.length} 個未儲存的帳戶，u 可以復原`,
      `已刪除 ${targets.length} 個帳戶，Ctrl-Z 可以復原${
        refused > 0 ? `；${refused} 個有交易不能刪，可以改成關閉（:close）` : ''
      }`,
      used > 0 || refused > 0 ? 'error' : 'info',
    )
    return true
  }

  function deleteRange(range: Range) {
    if (deleteLines(idsIn(range)))
      lastChange.current = { op: 'd', lines: range.to - range.from + 1 }
  }

  /** Keeps copies of the lines' settings for `p` (new accounts when pasted). */
  function yankLines(ids: Array<string>): Array<AccountRow> {
    const picked = linesOf(ids)
    if (picked.length === 0) return []
    yanked.current = picked.map((r) => ({ ...r, deleted: false, base: null }))
    say(`已複製 ${picked.length} 個帳戶的設定（p 貼成新帳戶）`)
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
    const text = toTsv(accountCells(picked, minorUnits))
    copiedText.current = text
    if (clipboard) clipboard.setData('text/plain', text)
    else
      navigator.clipboard
        .writeText(text)
        .catch(() => say('無法寫入剪貼簿', 'error'))
  }

  /**
   * A copy of an account is a new account with its kind, budget and card
   * settings, named as a copy, without a balance of its own.
   */
  function copyOf(r: AccountRow): AccountRow {
    return {
      ...r,
      id: crypto.randomUUID(),
      base: null,
      deleted: false,
      name: `${r.name}（複製）`,
      openingBalance: 0,
      openingBilled: 0,
      openingDate: today,
    }
  }

  /** Puts copies of the lines right after the last of them (Ctrl-D). */
  function duplicateLines(ids: Array<string>) {
    const picked = linesOf(ids).filter((r) => !r.deleted)
    if (picked.length === 0) return say('沒有可以複製的帳戶')
    const copies = picked.map(copyOf)
    const last = rows.indexOf(picked[picked.length - 1])
    const next = keepTogether(
      rows.toSpliced(last + 1, 0, ...copies),
      limitGroupOf,
    )
    change(next)
    setSub(null)
    setCursor((c) => ({ ...c, row: next.indexOf(copies[0]) }))
    setTicked(new Set())
    say(`已複製成 ${copies.length} 個新帳戶，改一下名稱（u 可以復原）`)
  }

  /**
   * Pastes spreadsheet lines as new accounts after the cursor's line
   * (`accountsFromCells`); the page's own copy pastes its copies, as `p`.
   */
  function pasteText(text: string) {
    if (text === copiedText.current && yanked.current.length > 0)
      return paste(true)
    const { rows: made, problems: bad } = accountsFromCells(
      parseTsv(text),
      minorUnits,
      () => newAccountRow(crypto.randomUUID(), today),
    )
    const note = bad.length
      ? `；第 ${bad.map((b) => b.line).join('、')} 行沒有貼上（${bad[0].message}）`
      : ''
    if (made.length === 0)
      return say(
        bad.length ? `沒有貼上${note.slice(1)}` : '剪貼簿裡沒有帳戶',
        'error',
      )
    const index = passGroup(rows.length === 0 ? 0 : cursor.row + 1)
    change(rows.toSpliced(index, 0, ...made))
    setSub(null)
    setCursor((c) => ({ ...c, row: index }))
    say(
      `已貼上 ${made.length} 個帳戶${note}（u 可以復原）`,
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
    if (yanked.current.length === 0) {
      return tell(
        '還沒有複製任何帳戶（yy，或 V 選取後按 y）',
        '還沒有複製任何帳戶：先勾選或在一行上按右鍵複製',
      )
    }
    const marked = new Set(rows.filter((r) => r.deleted).map((r) => r.id))
    const moving = new Set<string>()
    const lines = yanked.current.map((r) => {
      if (r.base && marked.has(r.id)) {
        moving.add(r.id)
        return { ...r, deleted: false }
      }
      return copyOf(r)
    })
    const at = rows.length === 0 ? 0 : cursor.row + (after ? 1 : 0)
    const index = at - rows.slice(0, at).filter((r) => moving.has(r.id)).length
    const kept = rows.filter((r) => !moving.has(r.id))
    const next = keepTogether(
      kept.toSpliced(index, 0, ...lines),
      limitGroupOf,
      new Set(lines.map((r) => r.id)),
    )
    change(next)
    setSub(null)
    setCursor((c) => ({ ...c, row: next.indexOf(lines[0]) }))
    lastChange.current = { op: after ? 'p' : 'P', lines: 1 }
    if (moving.size > 0) {
      yanked.current = yanked.current.map((r) => ({ ...r, base: null }))
      say(`已調整 ${moving.size} 個帳戶的順序（:w 儲存）`)
    }
  }

  /** After lines moved: the cursor (and a visual selection) follow theirs. */
  function follow(next: Array<AccountRow>) {
    const at = (row: number) => {
      const id = rows.at(row)?.id
      const i = next.findIndex((r) => r.id === id)
      return i >= 0 ? i : row
    }
    setSub(null)
    setCursor((c) => ({ ...c, row: at(c.row) }))
    if (mode === 'visual') setAnchor((a) => at(a))
  }

  /**
   * Alt-j / Alt-k (Alt-↓ / Alt-↑): moves the accounts `step` places among
   * the accounts kept (a count moves them further), together: a block keeps
   * together, and lines ticked apart each move. A card sharing a limit moves
   * among its group's, and past them takes them along (ADR-252). The cursor
   * follows.
   */
  function moveLines(ids: Array<string>, step: number) {
    const picked = linesOf(ids)
    if (picked.length === 0 || step === 0) return
    if (picked.some((r) => r.deleted))
      return tell(
        '標記刪除的帳戶不能搬：先 dd 取消刪除',
        '刪除的帳戶不能搬',
        'error',
      )
    const set = new Set(picked.map((r) => r.id))
    const dir = step < 0 ? -1 : 1
    let next = [...rows]
    let moved = false
    for (let n = 0; n < Math.abs(step); n++) {
      let any = false
      // Up from the top, down from the bottom, so a block keeps together.
      const indices = [...next.keys()]
      for (const i of dir < 0 ? indices : indices.toReversed()) {
        const j = i + dir
        if (!set.has(next[i].id) || j < 0 || j >= next.length) continue
        const there = next[j]
        if (set.has(there.id) || there.deleted) continue
        next[j] = next[i]
        next[i] = there
        any = true
      }
      if (!any) break
      moved = true
      next = keepTogether(next, limitGroupOf, set, dir)
    }
    if (!moved) {
      if (standard) say(dir < 0 ? '已經在最上面了' : '已經在最下面了')
      return
    }
    change(next)
    follow(next)
    const at = next.findIndex((r) => set.has(r.id))
    tell(`已搬到第 ${at + 1} 個（:w 儲存順序）`, `已搬到第 ${at + 1} 個`)
  }

  /**
   * `:m`: puts the accounts, together, at `to(kept)` among the other
   * accounts kept (0 the top, kept the bottom). The cursor follows.
   */
  function placeLines(ids: Array<string>, to: (kept: number) => number) {
    const block = linesOf(ids)
    if (block.length === 0) return
    if (block.some((r) => r.deleted))
      return tell(
        '標記刪除的帳戶不能搬：先 dd 取消刪除',
        '刪除的帳戶不能搬',
        'error',
      )
    const rest = rows.filter((r) => !block.includes(r))
    const kept = rest.filter((r) => !r.deleted).length
    const at = Math.max(0, Math.min(kept, to(kept)))
    const next = keepTogether(
      rest.toSpliced(at, 0, ...block),
      limitGroupOf,
      new Set(block.map((r) => r.id)),
    )
    if (next.every((r, i) => r === rows[i])) return
    change(next)
    follow(next)
    const n = next.indexOf(block[0]) + 1
    tell(`已搬到第 ${n} 個（:w 儲存順序）`, `已搬到第 ${n} 個`)
  }

  function repeat() {
    const last = lastChange.current
    if (!last) return say('沒有可以重複的動作')
    if (last.op === 'd') {
      return deleteRange({ from: cursor.row, to: cursor.row + last.lines - 1 })
    }
    paste(last.op === 'p')
  }

  function setClosed(ids: Array<string>, closed: boolean) {
    const n = patchRows(ids, (r) => (r.deleted ? null : { closed }))
    say(
      n === 0
        ? closed
          ? '選取的帳戶都已關閉'
          : '選取的帳戶都沒有關閉'
        : closed
          ? `已關閉 ${n} 個帳戶：不再出現在側欄和選單（:w 儲存）`
          : `已重新開啟 ${n} 個帳戶（:w 儲存）`,
    )
  }

  function openRegister() {
    if (!current?.base)
      return tell(
        '先 :w 儲存這個帳戶，才有明細',
        '這個帳戶還沒儲存，還沒有明細',
        'error',
      )
    void navigate({
      to: '/b/$budgetId/accounts/$accountId',
      params: { budgetId, accountId: current.id },
    })
  }

  /**
   * `za` (and the arrow by the name): shows or hides a loan's terms or a
   * card's settings as lines under its line (ADR-110, ADR-117); `zo` opens
   * them with the cursor on the first, `zc` closes them. j/k move through
   * them like any line.
   */
  function toggleDetails(id: string, enter: boolean, open?: boolean) {
    const row = rows.find((r) => r.id === id)
    if (!row || !foldable(row))
      return say('只有貸款、信用卡和還沒儲存的帳戶有展開的設定', 'error')
    const next = new Set(expanded)
    const show = open ?? !next.has(id)
    if (show) next.add(id)
    else next.delete(id)
    setExpanded(next)
    setSub(show && enter ? { line: 0, cell: 0 } : null)
    if (show)
      tell(
        `${detailsName(row)}在這一列底下：j k 移動、i 修改，:w 和帳戶一起儲存`,
        `${detailsName(row)}在這一列底下：點格子修改，改完自動儲存`,
      )
  }

  /** Moves down `n` lines, through the terms of open loans; the account it ends on. */
  function down(n: number): number {
    let r = cursor.row
    let at = sub
    for (let i = 0; i < n; i++) {
      const lines = detailLinesOf(rows[r])
      if (at === null) {
        if (lines.length > 0) at = { line: 0, cell: 0 }
        else if (r < rows.length - 1) r++
      } else if (at.line < lines.length - 1) {
        at = {
          line: at.line + 1,
          cell: Math.min(at.cell, lines[at.line + 1].cells.length - 1),
        }
      } else if (r < rows.length - 1) {
        r++
        at = null
      }
    }
    setCursor((c) => ({ ...c, row: r }))
    setSub(at)
    return r
  }

  /** Moves up `n` lines, through the terms of open loans; the account it ends on. */
  function up(n: number): number {
    let r = cursor.row
    let at = sub
    for (let i = 0; i < n; i++) {
      if (at === null) {
        if (r === 0) break
        r--
        const lines = detailLinesOf(rows[r])
        at = lines.length > 0 ? { line: lines.length - 1, cell: 0 } : null
      } else if (at.line > 0) {
        at = { line: at.line - 1, cell: 0 }
      } else {
        at = null
      }
    }
    setCursor((c) => ({ ...c, row: r }))
    setSub(at)
    return r
  }

  /** The cell of the terms the cursor is on, with the terms and its line. */
  function subLine(): {
    d: Details
    line: Details['lines'][number]
    cell: DetailCell
  } | null {
    if (!current || !sub) return null
    const d = detailsFor(current)
    const line = detailLinesOf(current).at(sub.line)
    const cell = line?.cells.at(sub.cell) ?? line?.cells.at(0)
    return d && line && cell ? { d, line, cell } : null
  }

  /**
   * Edits the cell of the terms the cursor is on, or `target` (a double
   * click), which the cursor then moves to.
   */
  function startSubEdit(
    clear: boolean,
    target?: { row: number; line: number; cell: number },
  ) {
    let at = subLine()
    if (target) {
      const row = rows.at(target.row)
      const d = row ? detailsFor(row) : null
      const line = d?.lines.at(target.line)
      const cell = line?.cells.at(target.cell)
      at = d && line && cell ? { d, line, cell } : null
    }
    if (!at) return
    const locked = at.d.locked(at.cell)
    if (locked) return say(locked, 'error')
    if (target) {
      setCursor((c) => ({ ...c, row: target.row }))
      setSub({ line: target.line, cell: target.cell })
    }
    setEdit(clear ? '' : at.d.text(at.cell))
    setPick(0)
    setNavigated(false)
    setSubEdit(true)
    setMode('insert')
  }

  /** The completion list of the cell being edited: a new line's kind, or a choice in the lines under it. */
  function editOptions(): Array<Suggestion> {
    if (mode !== 'insert') return []
    if (!subEdit) {
      if (cellEdit !== 'kind' || !current) return []
      return rankCell(
        kindOptions.map((o) => ({ value: o.label, label: o.label })),
        edit,
        kindLabel(current.kind),
        (o) => o.value,
      )
    }
    const at = subLine()
    if (!at) return []
    const options = at.d.options(at.cell)
    if (!options) return []
    const own = at.d.text(at.cell)
    const suggest = (o: Option) => ({ value: o.label, label: o.label })
    const fresh = edit === own ? [] : (at.d.fresh?.(at.cell, edit) ?? [])
    return [
      ...rankCell(options.map(suggest), edit, own, (o) => o.value),
      ...fresh.map(suggest),
    ]
  }

  function chosen(): string {
    const options = editOptions()
    if (options.length === 0) return edit
    const highlighted = options[Math.min(pick, options.length - 1)].value
    if (navigated) return highlighted
    if (edit === '' || options.some((o) => o.value === edit)) return edit
    return highlighted
  }

  /** Writes a value into the lines; the account as it then is, or null when refused. */
  function commitSub(text: string): AccountRow | null {
    const at = subLine()
    if (!at || !sub || !current) return null
    const patch = at.d.patch(at.cell, text)
    if (typeof patch === 'string') {
      say(patch, 'error')
      return null
    }
    const { cardEdit } = patch
    if (cardEdit?.groupId)
      // A group's name and total are the same for all its cards (ADR-248).
      patchRows(
        rows.map((r) => r.id),
        (r) => {
          if (r.id === current.id) return patch
          if (r.kind !== 'credit_card') return null
          const v = cardValues(r)
          const next = followGroup(v, cardEdit)
          return next === v ? null : { cardEdit: next }
        },
      )
    else if (Object.keys(patch).length > 0) patchRows([current.id], () => patch)
    setMessage(null)
    return { ...current, ...patch }
  }

  /**
   * A click elsewhere while a cell is edited takes what was typed, as Enter
   * would (a form under a cell is left as it was); false when it cannot.
   */
  function finishEditing(): boolean {
    if (mode !== 'insert') return true
    if (subEdit) {
      if (!commitSub(navigated ? chosen() : edit === '' ? edit : chosen()))
        return false
      endSubEdit()
      return true
    }
    if (!commitCell(chosen())) return false
    setMode('normal')
    return true
  }

  function endSubEdit() {
    setSubEdit(false)
    setMode('normal')
  }

  /**
   * After a value was taken (`next`, the account as it then is): on to the
   * next cell of the lines (`dir` 1, across the line, then down the lines)
   * or the one before (-1), past locked cells; past the last the editing
   * ends.
   */
  function stepSub(next: AccountRow | null, dir: 1 | -1) {
    const d = next ? detailsFor(next) : null
    if (!d || !sub) return
    const lines = d.lines
    const cells = (line: number) => lines[line]?.cells ?? []
    let to = { line: sub.line, cell: sub.cell + dir }
    for (;;) {
      if (dir > 0 && to.cell >= cells(to.line).length)
        to = { line: to.line + 1, cell: 0 }
      if (dir < 0 && to.cell < 0)
        to = { line: to.line - 1, cell: cells(to.line - 1).length - 1 }
      if (to.line < 0 || to.line >= lines.length) {
        endSubEdit()
        return
      }
      if (!d.locked(cells(to.line)[to.cell])) break
      to = { ...to, cell: to.cell + dir }
    }
    setSub(to)
    setEdit(d.text(cells(to.line)[to.cell]))
    setCaretPoint(null)
    setPick(0)
    setNavigated(false)
  }

  /**
   * Standard mode: keeps the value of the lines' cell and goes on (Tab to
   * the next cell, Enter or ↓ to the line below); false when it cannot be
   * kept.
   */
  function finishSub(move: 'stay' | 'next' | 'prev' | 'down' | 'up'): boolean {
    const across = move === 'next' || move === 'prev'
    const next = commitSub(
      across || navigated ? chosen() : edit === '' ? edit : chosen(),
    )
    if (!next) return false
    if (across) {
      stepSub(next, move === 'next' ? 1 : -1)
      return true
    }
    endSubEdit()
    if (move === 'down') down(1)
    if (move === 'up') up(1)
    return true
  }

  function runSubInsert(k: Key): boolean {
    const options = editOptions()
    switch (k) {
      case '<C-n>':
      case '<Down>':
        setPick(nextPick(options.length, taken(options), 1))
        setNavigated(true)
        return true
      case '<C-p>':
      case '<Up>':
        setPick(nextPick(options.length, taken(options), -1))
        setNavigated(true)
        return true
      case '<Tab>':
        stepSub(commitSub(chosen()), 1)
        return true
      case '<CR>':
      case '<Esc>':
        if (commitSub(navigated ? chosen() : edit === '' ? edit : chosen()))
          endSubEdit()
        return true
      case '<C-c>':
        endSubEdit()
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (commitSub(chosen())) {
          endSubEdit()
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

  function taken(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    if (!navigated && edit === '') return -1
    return options.findIndex((o) => o.value === chosen())
  }

  /** `o` and `dd` on the terms: rate changes come and go. */
  function addRateLine() {
    const at = subLine()
    const v = current?.kind === 'loan' ? loanOf(current) : null
    if (!at || !current || !sub || !v)
      return say('帳單設定沒有可以新增的列：i 修改它的值', 'error')
    const rate = (at.cell as LoanCell).rate ?? rateOf(at.line)
    const after = rate ?? v.rates.length - 1
    const next = addRate(v, after, today)
    patchRows([current.id], () => ({ loan: next }))
    const lines = loanLines(next)
    const line = lines.findIndex((l) => l.cells[0].rate === after + 1)
    setSub({ line, cell: 0 })
    say('已加一段利率調整：輸入生效日和利率（:w 儲存）')
    // Standard mode goes on to typing its date.
    if (standard && line >= 0) {
      setEdit(loanCellText(next, lines[line].cells[0], refs))
      setPick(0)
      setNavigated(false)
      setCaretPoint(null)
      setSubEdit(true)
      setMode('insert')
    }
  }

  function removeRateLine() {
    const at = subLine()
    const v = current?.kind === 'loan' ? loanOf(current) : null
    if (!at || !current) return
    const rate = v ? rateOf(at.line) : undefined
    if (!v || rate === undefined)
      return tell(
        `${v ? '貸款條件' : '帳單設定'}不能刪：zc 收起，或改它的值`,
        `${v ? '貸款條件' : '帳單設定'}不能刪：按名稱旁的箭頭收起，或改它的值`,
        'error',
      )
    const next = removeRate(v, rate)
    if (typeof next === 'string') return say(next, 'error')
    patchRows([current.id], () => ({ loan: next }))
    setSub((s) => (s ? { line: s.line - 1, cell: 0 } : s))
  }

  /** Which rate period a line of a loan's terms is, if it is one. */
  function rateOf(line: Details['lines'][number]): number | undefined {
    for (const c of line.cells) {
      const rate = (c as LoanCell).rate
      if (rate !== undefined) return rate
    }
    return undefined
  }

  // ---------- visual mode

  function startVisual(from: number, to: number) {
    if (rows.length === 0) return say('還沒有帳戶，按 o 新增一個')
    setAnchor(clamp(from))
    setCursor((c) => ({ ...c, row: clamp(to) }))
    setMessage(null)
    setMode('visual')
  }

  function endVisual() {
    lastVisual.current = { anchor, row: cursor.row }
    setMode('normal')
  }

  // ---------- cells

  function startEdit(index: number, colIndex: number, clear = false) {
    const row = rows.at(index)
    const col = columns[colIndex]
    if (!row)
      return tell(
        '還沒有帳戶，按 o 新增一個',
        '還沒有帳戶，按「新增帳戶」新增一個',
      )
    const reason = lockedHere(row, col)
    if (reason) return say(reason, 'error')
    if (col === 'status') {
      setCursor({ row: index, col: colIndex })
      return setClosed([row.id], !row.closed)
    }
    // Whether a new bank or cash account is on budget is ticked (ADR-137).
    if (col === 'onBudget') {
      setCursor({ row: index, col: colIndex })
      patchRows([row.id], (r) => ({ onBudget: !r.onBudget }))
      return say(
        row.onBudget
          ? '改成預算外：只追蹤餘額，不能分到預算（:w 儲存）'
          : '改成計入預算（:w 儲存）',
      )
    }
    // A card's settings are the lines under it (ADR-117).
    if (col === 'card') {
      setCursor({ row: index, col: colIndex })
      if (!standard) return toggleDetails(row.id, true, true)
      // Standard mode edits the first of them at once.
      setExpanded(new Set(expanded).add(row.id))
      return startSubEdit(false, { row: index, line: 0, cell: 0 })
    }
    // A new card's balance is its latest bill and what is not billed yet,
    // typed in the lines under it (ADR-137).
    if (col === 'balance' && row.kind === 'credit_card') {
      const line =
        detailsFor(row)?.lines.findIndex((l) =>
          l.cells.some((c) => c.key === 'openingBilled'),
        ) ?? -1
      if (line < 0) return
      setCursor({ row: index, col: colIndex })
      setExpanded(new Set(expanded).add(row.id))
      startSubEdit(clear, { row: index, line, cell: 0 })
      return say('信用卡的餘額分成本期帳單和未出帳金額，Tab 到下一格')
    }
    if (col !== 'name' && col !== 'kind' && col !== 'balance')
      return say('這一欄是算出來的', 'error')
    startCell(row, col, clear)
  }

  /** Insert mode in a cell of the account's own line. */
  function startCell(row: AccountRow, col: TypedColumn, clear = false) {
    setCursor((c) => ({ ...c, col: columns.indexOf(col) }))
    setCellEdit(col)
    setEdit(clear ? '' : accountCellText(row, col, minorUnits))
    setPick(0)
    setNavigated(false)
    setSubEdit(false)
    setMode('insert')
  }

  /** Writes what was typed into the cell edited; the account as it then is, or null when refused. */
  function commitCell(text: string): AccountRow | null {
    if (!current) return null
    if (cellEdit === 'name') return commitName(text)
    const patch =
      cellEdit === 'kind'
        ? kindPatch(current, text)
        : balancePatch(current, text, minorUnits)
    if (typeof patch === 'string') {
      say(patch, 'error')
      return null
    }
    opened.current = null
    if (Object.keys(patch).length > 0) patchRows([current.id], () => patch)
    setMessage(null)
    return { ...current, ...patch }
  }

  /**
   * After a new line's kind is chosen: a loan's terms and a card's settings
   * open under it, with the cursor on the first (standard mode editing it).
   * False when the line has none to open.
   */
  function afterKind(row: AccountRow): boolean {
    if (row.base) return false
    if (row.kind !== 'loan' && row.kind !== 'credit_card') return false
    const loan =
      row.kind === 'loan'
        ? (row.loan ?? loanFieldValues(null, minorUnits, today))
        : null
    if (loan)
      setRows((list) =>
        list.map((r) => (r.id === row.id ? { ...r, loan: r.loan ?? loan } : r)),
      )
    setExpanded(new Set(expanded).add(row.id))
    setSub({ line: 0, cell: 0 })
    if (standard) {
      // Standard mode goes on typing, in the first of the lines.
      const d = detailsFor(loan ? { ...row, loan } : row)
      const first = d?.lines.at(0)?.cells.at(0)
      setEdit(d && first ? d.text(first) : '')
      setPick(0)
      setNavigated(false)
      setCaretPoint(null)
      setSubEdit(true)
      setMode('insert')
      say(
        row.kind === 'loan'
          ? '填貸款條件：Tab 下一格，Enter 下一列；不填就只記目前欠款'
          : '填結帳日、繳款截止日，和本期帳單、未出帳金額：Tab 下一格，Enter 下一列',
      )
      return true
    }
    say(
      row.kind === 'loan'
        ? '填貸款條件：j k 移動、i 修改；不填就只記目前欠款'
        : '填結帳日、繳款截止日，和本期帳單、未出帳金額：j k 移動、i 修改',
    )
    return true
  }

  /** Tab in a cell of a new line: name, kind, then the balance. */
  function tabFrom(row: AccountRow) {
    if (row.base) return setMode('normal')
    if (cellEdit === 'name') return startCell(row, 'kind')
    if (cellEdit === 'kind') {
      if (row.kind === 'loan' || row.kind === 'credit_card') {
        setMode('normal')
        return afterKind(row)
      }
      return startCell(row, 'balance')
    }
    setMode('normal')
    say(
      `餘額是 ${row.openingDate.replaceAll('-', '/')} 的；別天的話 za 展開改餘額日期`,
    )
  }

  /**
   * Standard mode: keeps the cell of the account's own line and goes on.
   * Tab and Shift-Tab go along a new line (name, kind, balance; after a
   * loan's or a card's kind into the lines under it), Enter and ↓ ↑ to the
   * line below or above. False when what was typed cannot be kept.
   */
  function finishCell(move: 'stay' | 'next' | 'prev' | 'down' | 'up'): boolean {
    const row = commitCell(chosen())
    if (!row) return false
    setCaretPoint(null)
    if (!row.base && move === 'next') {
      if (cellEdit === 'name') {
        startCell(row, 'kind')
        return true
      }
      if (cellEdit === 'kind') {
        if (!afterKind(row)) startCell(row, 'balance')
        return true
      }
    }
    if (!row.base && move === 'prev' && cellEdit !== 'name') {
      startCell(row, cellEdit === 'balance' ? 'kind' : 'name')
      return true
    }
    setMode('normal')
    // A loan or a card goes on to the lines under it.
    if (cellEdit === 'kind' && afterKind(row)) return true
    if (!row.base && move === 'next' && cellEdit === 'balance')
      say(
        `餘額是 ${row.openingDate.replaceAll('-', '/')} 的；別天的話按名稱旁的箭頭展開，改餘額日期`,
      )
    if (move === 'down') down(1)
    if (move === 'up') up(1)
    return true
  }

  function commitName(text: string): AccountRow | null {
    if (!current) return null
    opened.current = null
    const name = text.trim()
    if (!name) {
      say('請輸入帳戶名稱', 'error')
      return null
    }
    const next = { ...current, name }
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      change(rows.with(cursor.row, next))
      clearProblems([current.id])
    }
    setMessage(null)
    return next
  }

  // ---------- saving

  function messageFor(code: string, fallback: string): string {
    const known = errorCodeMessage(code)
    return known === '發生未知錯誤' ? fallback : known
  }

  /**
   * The lines a save sends, those `held` aside: changed, or in a new place
   * in the order; `at` is each line's place, counted without new lines held
   * back (which the server does not have yet), so a line typed in at the
   * top does not move the others until it is saved itself.
   */
  function pendingRows(held: (r: AccountRow) => boolean): {
    lines: Array<AccountRow>
    at: Map<string, number>
  } {
    const at = places(rows.filter((r) => r.base || !held(r)))
    // Once one moved, every account whose saved place is another is sent: a
    // place loaded is not the one saved where friends' accounts were left
    // out or a group's cards were listed together.
    const kept = rows.filter((r) => r.base && !r.deleted)
    const moved = kept.some((r) => at.get(r.id) !== was.get(r.id))
    const lines = rows.filter(
      (r) =>
        !held(r) &&
        (accountStatus(r, minorUnits) !== 'clean' ||
          (moved && !r.deleted && at.get(r.id) !== r.base?.sortOrder)),
    )
    return { lines, at }
  }

  /**
   * Saves the buffer (:w). Standard mode saves as it goes (ADR-155): it
   * leaves out `except`, the line being typed in, and lines with problems,
   * which wait until they are fixed, as does anything changed meanwhile.
   * The batch is all or nothing, so lines it refuses (`refused`) are held
   * back and the rest sent again, once.
   */
  async function save(
    except: string | null = null,
    refused?: Map<string, AccountProblem>,
  ): Promise<boolean> {
    const found = new Map<string, AccountProblem>(refused)
    for (const row of rows) {
      if (row.id === except || found.has(row.id)) continue
      if (accountStatus(row, minorUnits) === 'clean') continue
      const p = validateAccount(row, rows, minorUnits)
      if (p) found.set(row.id, p)
    }
    if (found.size > 0) {
      reportProblems(found)
      if (!standard) return false
    }
    const held = (r: AccountRow) => r.id === except || found.has(r.id)
    const { lines: waiting, at } = pendingRows(held)
    const upserts = waiting
      .filter((r) => !r.deleted)
      .map((r) => toAccountInput(r, at.get(r.id) ?? 0, minorUnits))
    const deletes = waiting.filter((r) => r.deleted && r.base).map((r) => r.id)
    if (upserts.length === 0 && deletes.length === 0) {
      if (found.size > 0) return false
      if (!standard) say('沒有需要儲存的變更')
      return true
    }
    // What was sent, to tell it from what changed while it was out.
    const sent = new Map(waiting.map((r) => [r.id, JSON.stringify(r)]))
    setSaving(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/accounts/batch',
        { params: { path: { budgetId } }, body: { upserts, deletes } },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const fromServer = new Map<string, AccountProblem>()
        for (const p of error.errors) {
          fromServer.set(p.id, {
            field: (columns as Array<string>).includes(p.field)
              ? (p.field as AccountColumn)
              : null,
            message: messageFor(p.code, p.message),
          })
        }
        // Standard mode: the lines refused wait, the rest are saved.
        if (
          standard &&
          !refused &&
          [...fromServer.keys()].some((id) => sent.has(id))
        )
          return save(except, new Map([...found, ...fromServer]))
        return reportProblems(
          standard ? new Map([...found, ...fromServer]) : fromServer,
        )
      }
      if (!data) {
        const code = 'code' in error ? String(error.code) : ''
        say(
          `${messageFor(code, '儲存失敗，請稍後再試')}；變更仍保留在草稿裡`,
          'error',
        )
        return false
      }
      const fresh = await reload()
      const loans = upserts.filter((u) => u.loan).map((u) => u.id)
      if (loans.length > 0) onLoansSaved(loans)
      if (standard) {
        // Lines still unsaved (the one typed in, those with problems, and
        // any changed meanwhile) are laid over what was saved, in the
        // page's order; undo keeps working (`rebased`).
        const lines = latest.current
        const left = lines.filter(
          (r) =>
            accountStatus(r, minorUnits) !== 'clean' &&
            sent.get(r.id) !== JSON.stringify(r),
        )
        const next = initialRows(
          fresh,
          {
            version: DRAFT_VERSION,
            rows: left,
            order: lines.map((r) => r.id),
          },
          minorUnits,
        )
        setLoaded(fresh)
        setRows(next)
        setProblems(found)
        setCursor((c) => {
          const id = lines[c.row]?.id
          const i = next.findIndex((r) => r.id === id)
          return { ...c, row: i >= 0 ? i : clamp(c.row, next.length) }
        })
        setSavedAt(Date.now())
        return true
      }
      const next = fresh.map(rowFromAccount)
      const here = next.findIndex((r) => r.id === current?.id)
      writeDraft(key, null, minorUnits)
      history.current = { undo: [], redo: [] }
      setLoaded(fresh)
      setRows(next)
      setProblems(new Map())
      setCursor((c) => ({
        ...c,
        row: here >= 0 ? here : clamp(c.row, next.length),
      }))
      say(`已儲存：${data.upserted} 個新增或修改，${data.deleted} 個刪除`)
      return true
    } catch {
      say('無法連線至伺服器；變更仍保留在草稿裡', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  function reportProblems(found: Map<string, AccountProblem>): false {
    setProblems(found)
    const first = rows.findIndex((r) => found.has(r.id))
    const p = found.get(rows[first]?.id ?? '')
    // Standard mode saved by itself: the problem stays on its line, the
    // cursor where the user went.
    if (standard) {
      say(
        `${found.size} 個帳戶還沒儲存：${problemText(p?.message ?? '')}（改好就會儲存）`,
        'error',
      )
      return false
    }
    if (first >= 0) {
      const col = p?.field ? columns.indexOf(p.field) : -1
      setCursor({ row: first, col: col >= 0 ? col : cursor.col })
    }
    say(`${found.size} 個帳戶有問題，沒有儲存：${p?.message ?? ''}`, 'error')
    return false
  }

  function discard() {
    const fresh = loaded.map(rowFromAccount)
    writeDraft(key, null, minorUnits)
    change(fresh)
    setProblems(new Map())
    setCursor((c) => ({ ...c, row: clamp(c.row, fresh.length) }))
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
      if (await save()) openRegister()
    } else if (cmd === 'q' || cmd === 'q!') {
      if (dirty > 0 && cmd === 'q')
        say(
          `還有 ${dirty} 個帳戶未儲存（:w 儲存，:q! 離開並保留草稿）`,
          'error',
        )
      else void navigate({ to: '/b/$budgetId', params: { budgetId } })
    } else if (cmd === 'e!') {
      discard()
    } else if (cmd === 'close' || cmd === 'reopen') {
      setClosed(ids, cmd === 'close')
    } else if (/^m(ove)?\s*(\d+|\$)$/.test(cmd)) {
      // :m 3 puts the account (or the selected ones) third; :m 0 at the
      // top, :m $ at the bottom.
      const target = cmd.replace(/^m(ove)?\s*/, '')
      placeLines(ids, (kept) =>
        target === '$' ? kept : Math.max(0, Number(target) - 1),
      )
    } else if (cmd === 'loan') {
      if (current) toggleDetails(current.id, true, true)
    } else if (cmd === 'open') {
      openRegister()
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
      if (op === 'dd')
        return done(() => (sub ? removeRateLine() : deleteRange(counted)))
      if (op === 'yy') return done(() => yank(counted))
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
      if (op === 'gx') return done(openRegister)
      if (current && (op === 'za' || op === 'zo' || op === 'zc'))
        return done(() =>
          toggleDetails(
            current.id,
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
      const dir = p.op === '<C-w>' ? windowDirection(k) : null
      if (dir) return done(() => movePane(dir, gridRef.current))
      pending.current = { count: '', op: '' }
      return true
    }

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
      case '<Tab>':
        return done(() => {
          if (!sub) return moveTo(cursor.row, cursor.col + count)
          const cells = detailLinesOf(current).at(sub.line)?.cells.length ?? 1
          setSub({ ...sub, cell: Math.min(cells - 1, sub.cell + count) })
        })
      case 'h':
      case '<Left>':
      case 'b':
      case '<S-Tab>':
        return done(() =>
          sub
            ? setSub({ ...sub, cell: Math.max(0, sub.cell - count) })
            : moveTo(cursor.row, cursor.col - count),
        )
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
      // Moving accounts, as editors move lines: Alt-j down, Alt-k up.
      case '<M-j>':
      case '<M-Down>':
        return done(() =>
          moveLines(
            visual && selection
              ? idsIn(selection)
              : current
                ? [current.id]
                : [],
            count,
          ),
        )
      case '<M-k>':
      case '<M-Up>':
        return done(() =>
          moveLines(
            visual && selection
              ? idsIn(selection)
              : current
                ? [current.id]
                : [],
            -count,
          ),
        )
      case 'g':
      case 'z':
      case '<C-w>':
        pending.current = { count: p.count, op: k }
        return true
      case ':':
        return done(() => {
          if (visual && selection) {
            commandIds.current = idsIn(selection)
            endVisual()
          }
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
            const all = rows.slice(range.from, range.to + 1)
            setClosed(idsIn(range), !all.every((r) => r.closed))
          })
        default:
          pending.current = { count: '', op: '' }
          return false
      }
    }

    switch (k) {
      case 'v':
      case 'V':
        return done(() => {
          setSub(null)
          startVisual(cursor.row, cursor.row + count - 1)
        })
      case 'd':
      case 'y':
        pending.current = { count: p.count, op: k }
        return true
      case 'i':
      case 'a':
      case '<CR>':
      case '<F2>':
        return done(() =>
          sub ? startSubEdit(false) : startEdit(cursor.row, cursor.col),
        )
      case 'c':
      case 's':
        return done(() =>
          sub ? startSubEdit(true) : startEdit(cursor.row, cursor.col, true),
        )
      case 'x':
        return done(() => {
          if (current) setClosed(idsIn(counted), !current.closed)
        })
      case 'o':
        return done(() =>
          sub ? addRateLine() : openRow(rows.length === 0 ? 0 : cursor.row + 1),
        )
      case 'O':
        return done(() => (sub ? addRateLine() : openRow(cursor.row)))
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
    if (subEdit) return runSubInsert(k)
    const options = editOptions()
    switch (k) {
      case '<C-n>':
      case '<Down>':
      case '<C-p>':
      case '<Up>':
        if (options.length === 0) return false
        setPick(
          nextPick(
            options.length,
            taken(options),
            k === '<C-n>' || k === '<Down>' ? 1 : -1,
          ),
        )
        setNavigated(true)
        return true
      case '<Tab>': {
        const row = commitCell(chosen())
        // A new account goes on to what it is; a saved one is done.
        if (row) tabFrom(row)
        return true
      }
      case '<CR>':
      case '<Esc>': {
        if (k === '<Esc>' && dropOpened()) return true
        const row = commitCell(chosen())
        if (!row) return true
        setMode('normal')
        if (cellEdit === 'kind') afterKind(row)
        return true
      }
      case '<C-c>':
        if (dropOpened()) return true
        setMode('normal')
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (commitCell(chosen())) {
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

  /** A click on a cell of an account's own line. */
  function pickCell(index: number, col: number, click: Click) {
    if (!finishEditing()) return
    if (standard) {
      setSub(null)
      setCursor({ row: index, col })
      if (click.extend) return tickRange(tickFrom.current, index)
      if (click.toggle) return toggleTick(index)
      tickFrom.current = index
      // A click edits the cell at once, the caret where it was; a yes/no
      // cell switches, and what cannot be edited says why.
      const row = rows.at(index)
      const c = columns[col]
      if (!row) return
      const reason =
        lockedHere(row, c) ?? (c === 'cleared' ? '這一欄是算出來的' : null)
      if (reason) return say(reason)
      const typed =
        c === 'name' ||
        c === 'kind' ||
        (c === 'balance' && row.kind !== 'credit_card')
      setCaretPoint(typed ? { x: click.x, y: click.y } : null)
      startEdit(index, col)
      return
    }
    if (click.extend) {
      if (mode !== 'visual') setAnchor(cursor.row)
      setMode('visual')
      setCursor({ row: index, col })
      gridRef.current?.focus({ preventScroll: true })
      return
    }
    if (mode === 'visual') endVisual()
    setMode('normal')
    setSub(null)
    setCursor({ row: index, col })
    if (click.enter) startEdit(index, col)
  }

  /** Starts editing the cursor's cell from the keyboard, with `first` typed. */
  function editHere(first?: string) {
    setCaretPoint(null)
    const clear = first !== undefined
    if (sub) {
      startSubEdit(clear)
      if (clear) setEdit(first)
      return
    }
    // Typing a character only edits a cell that is typed in.
    const typed =
      column === 'name' ||
      column === 'kind' ||
      (column === 'balance' && current?.kind !== 'credit_card')
    if (clear && !typed) return
    startEdit(cursor.row, cursor.col, clear)
    if (clear && current && !lockedHere(current, column)) setEdit(first)
  }

  /** Ordinary keys on the grid in standard mode; false leaves them to the browser. */
  function standardKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    // ↑ ↓ go through the lines under an account too; with Shift they tick
    // accounts from the one ticked last.
    const step = (dir: 1 | -1) => {
      if (e.shiftKey) {
        const to = clamp(cursor.row + dir)
        tickRange(tickFrom.current, to)
        moveTo(to, cursor.col)
        return
      }
      tickFrom.current = dir > 0 ? down(1) : up(1)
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
    // Alt-↑ and Alt-↓ move accounts in the order.
    if (e.altKey) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        moveLines(targetIds(), e.key === 'ArrowUp' ? -1 : 1)
        return true
      }
      return false
    }
    // Along the line: the account's columns, or the cells of a line under it.
    const along = (dir: 1 | -1) => {
      if (!sub) return moveTo(cursor.row, cursor.col + dir)
      const cells = detailLinesOf(current).at(sub.line)?.cells.length ?? 1
      setSub({ ...sub, cell: Math.max(0, Math.min(cells - 1, sub.cell + dir)) })
    }
    switch (e.key) {
      case 'ArrowDown':
        step(1)
        return true
      case 'ArrowUp':
        step(-1)
        return true
      case 'ArrowRight':
        along(1)
        return true
      case 'ArrowLeft':
        along(-1)
        return true
      case 'Tab':
        along(e.shiftKey ? -1 : 1)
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
        editHere()
        return true
      case ' ':
        toggleTick(cursor.row)
        return true
      case 'Delete':
      case 'Backspace':
        // On a loan's rate change (nothing ticked): that period goes.
        if (sub && ticked.size === 0) removeRateLine()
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

  /** Keys in a cell editor in standard mode (the account's line or a line under it). */
  function standardEditKey(e: React.KeyboardEvent): boolean {
    const options = editOptions()
    const ctrl = e.ctrlKey || e.metaKey
    const finish = subEdit ? finishSub : finishCell
    // Ctrl-S keeps the cell; the change is then saved at once.
    if (ctrl && e.key.toLowerCase() === 's') {
      if (finish('stay')) tried.current = ''
      return true
    }
    if (ctrl || e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const below = e.key === 'ArrowDown'
        // In a list: its options; otherwise the line below or above.
        if (options.length > 0) return runInsert(below ? '<Down>' : '<Up>')
        finish(below ? 'down' : 'up')
        return true
      }
      case 'Tab':
        finish(e.shiftKey ? 'prev' : 'next')
        return true
      // Enter keeps the cell and goes to the line below, as a spreadsheet.
      case 'Enter':
        finish('down')
        return true
      // Esc gives the cell up (a new line not typed in yet goes).
      case 'Escape':
        return runInsert('<C-c>')
    }
    return false
  }

  /** The context menu opens on a line: on the ticked ones if it is one of them. */
  function onContextLine(e: React.MouseEvent) {
    const target = e.target as HTMLElement
    const el = target.closest<HTMLElement>('[data-row-id]')
    const index = el ? rows.findIndex((r) => r.id === el.dataset.rowId) : -1
    if (index < 0 || !el) return
    if (!finishEditing()) return
    if (standard) {
      if (!ticked.has(rows[index].id)) setTicked(new Set())
    } else if (mode === 'visual') {
      // On the selection the menu acts on it; elsewhere on that line alone.
      if (selection && index >= selection.from && index <= selection.to) return
      endVisual()
    }
    const col = Number(target.closest<HTMLElement>('[data-col]')?.dataset.col)
    setCursor((c) => ({ row: index, col: Number.isNaN(col) ? c.col : col }))
    // On a line under the account: the cursor goes to it, for its own items.
    const line = el.dataset.detail
    setSub(
      line === undefined
        ? null
        : {
            line: Number(line),
            cell: Number(
              target.closest<HTMLElement>('[data-cell]')?.dataset.cell ?? 0,
            ),
          },
    )
  }

  /** A `:` command from the menu, on what the menu acts on. */
  function menuCommand(name: string, args = '') {
    commandIds.current = targetIds()
    if (args) {
      setCommand(`${name} ${args}`)
      setMode('command')
      return
    }
    void runCommand(name)
  }

  /** The context menu's items, on what `targetIds()` names. */
  function lineMenu() {
    const ids = targetIds()
    const picked = linesOf(ids)
    const n = picked.length
    const live = picked.filter((r) => !r.deleted)
    const one = n === 1 ? picked[0] : null
    // On a line of a loan's terms: its rate changes come and go there.
    const term = subLine()
    const onLoan = term !== null && current?.kind === 'loan'
    const onRate = onLoan && rateOf(term.line) !== undefined
    // A menu action ends a visual selection, as its key would.
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') endVisual()
      void run()
    }
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    const count = n > 1 ? ` ${n} 個` : ''
    const at = one ? (places(rows).get(one.id) ?? 0) + 1 : 1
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
          複製成新帳戶{keys('yyp', 'Ctrl-D')}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={act(() => openRow(rows.length === 0 ? 0 : cursor.row + 1))}
        >
          新增帳戶{keys(sub ? '' : 'o')}
        </ContextMenuItem>
        {one?.base && (
          <ContextMenuItem onSelect={act(openRegister)}>
            打開明細{keys('gx')}
          </ContextMenuItem>
        )}
        {one && foldable(one) && (
          <ContextMenuItem
            onSelect={act(() =>
              toggleDetails(one.id, false, !expanded.has(one.id)),
            )}
          >
            {expanded.has(one.id) ? '收起' : '展開'}
            {detailsName(one)}
            {keys('za')}
          </ContextMenuItem>
        )}
        {onLoan && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={act(addRateLine)}>
              新增利率調整{keys('o')}
            </ContextMenuItem>
            {onRate && (
              <ContextMenuItem
                variant="destructive"
                onSelect={act(removeRateLine)}
              >
                刪除這段利率調整{keys('dd', 'Delete')}
              </ContextMenuItem>
            )}
          </>
        )}
        {live.length > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={act(() => moveLines(ids, -1))}>
              上移{count}
              {keys('Alt-k', 'Alt-↑')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={act(() => moveLines(ids, 1))}>
              下移{count}
              {keys('Alt-j', 'Alt-↓')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={act(() => menuCommand('m', String(at)))}>
              搬到第幾個…{keys(':m')}
            </ContextMenuItem>
            <ContextMenuSeparator />
            {live.every((r) => r.closed) ? (
              <ContextMenuItem onSelect={act(() => menuCommand('reopen'))}>
                重新開啟{count}
                {keys('x', ':reopen')}
              </ContextMenuItem>
            ) : (
              <ContextMenuItem onSelect={act(() => menuCommand('close'))}>
                關閉{count}
                {keys('x', ':close')}
              </ContextMenuItem>
            )}
          </>
        )}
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

  const feed = useKeyFeed(keymap, 'accounts', (k) => {
    if (mode === 'insert') return runInsert(k)
    if (mode === 'command') return runCommandKey(k)
    return runNormal(k)
  })

  // ---------- render

  const problem = current ? problems.get(current.id) : undefined
  const line =
    mode === 'command'
      ? null
      : (message ??
        (problem
          ? { text: problemText(problem.message), tone: 'error' as const }
          : null))
  const tickedLines = linesOf([...ticked])

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          addLabel="新增帳戶"
          onAdd={() => {
            if (finishEditing()) openRow(rows.length === 0 ? 0 : cursor.row + 1)
          }}
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="個"
          actions={[
            { label: '複製', run: () => copyLines(targetIds()) },
            { label: '上移', run: () => moveLines(targetIds(), -1) },
            { label: '下移', run: () => moveLines(targetIds(), 1) },
            tickedLines.length > 0 && tickedLines.every((r) => r.closed)
              ? {
                  label: '重新開啟',
                  run: () => setClosed(targetIds(), false),
                }
              : { label: '關閉', run: () => setClosed(targetIds(), true) },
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
        aria-label="帳戶"
        aria-rowcount={rows.length}
        data-pane="accounts"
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
                if (finishEditing())
                  gridRef.current?.focus({ preventScroll: true })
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
                      {accountLabels[c]}
                    </span>
                  ))}
                </div>

                {rows.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    還沒有帳戶。
                    {standard ? (
                      '按「新增帳戶」'
                    ) : (
                      <>
                        按{' '}
                        <kbd className="font-mono text-foreground">o</kbd>{' '}
                      </>
                    )}
                    新增你的銀行帳戶、信用卡和現金，填入今天的餘額，預算就從這些錢開始。
                  </p>
                )}

                <div>
                  {rows.map((row, index) => {
                    const at = index === cursor.row
                    const run = runs.get(index)
                    const selected =
                      selection !== null &&
                      index >= selection.from &&
                      index <= selection.to
                    const shown = (
                      <div key={row.id} className="relative">
                        {((at && !sub) || selected) && (
                          <div
                            aria-hidden
                            className={cn(
                              'pointer-events-none absolute inset-x-0 top-0',
                              selected
                                ? 'border-l-2 border-kraft bg-kraft/15'
                                : 'bg-accent/50',
                            )}
                            style={{ height: ROW_HEIGHT }}
                          />
                        )}
                        {at && !sub && mode !== 'insert' && (
                          <div
                            aria-hidden
                            className="pointer-events-none absolute top-0 z-10 border-2 border-kraft/40 group-focus:border-kraft"
                            style={{
                              left: layout.lefts[column],
                              width: layout.widths[column],
                              height: ROW_HEIGHT,
                            }}
                          />
                        )}
                        <AccountLine
                          row={row}
                          index={index}
                          layout={layout}
                          state={states[index]}
                          problem={problems.get(row.id)}
                          minorUnits={minorUnits}
                          open={expanded.has(row.id)}
                          grouped={run !== undefined}
                          foldable={foldable(row)}
                          onToggle={() => {
                            // What is typed is kept first, as any click does.
                            if (finishEditing()) toggleDetails(row.id, false)
                          }}
                          ticked={standard ? ticked.has(row.id) : null}
                          onTick={(shift) => {
                            if (!finishEditing()) return
                            if (shift) tickRange(tickFrom.current, index)
                            else toggleTick(index)
                          }}
                          onPick={(col, click) => pickCell(index, col, click)}
                        />

                        {at && mode === 'insert' && !subEdit && (
                          <div
                            data-cell-editor
                            className="absolute top-0 z-30"
                            style={{
                              left: layout.lefts[cellEdit],
                              width: Math.max(layout.widths[cellEdit], 120),
                            }}
                          >
                            <CellEditor
                              inputRef={inputRef}
                              value={edit}
                              label={
                                cellEdit === 'balance'
                                  ? balanceLabel(row.kind)
                                  : accountLabels[cellEdit]
                              }
                              numeric={
                                cellEdit === 'balance' ? 'amount' : undefined
                              }
                              width={Math.max(layout.widths[cellEdit], 120)}
                              options={feed.waiting ? [] : editOptions()}
                              pick={taken(editOptions())}
                              caretPoint={caretPoint}
                              onChange={(value) => {
                                setEdit(value)
                                setPick(0)
                                setNavigated(false)
                              }}
                              onKeyDown={(e) => {
                                if (!standard)
                                  return feed.onInsertKeyDown(e, (n) =>
                                    setEdit(
                                      eraseBeforeCaret(
                                        inputRef.current,
                                        edit,
                                        n,
                                      ),
                                    ),
                                  )
                                if (e.nativeEvent.isComposing) return
                                if (standardEditKey(e)) e.preventDefault()
                              }}
                              onChoose={(i) => {
                                // A clicked suggestion is taken, as Enter takes it.
                                const chosenRow = commitCell(
                                  editOptions()[i].value,
                                )
                                if (!chosenRow) return
                                setMode('normal')
                                if (cellEdit === 'kind') afterKind(chosenRow)
                              }}
                            />
                          </div>
                        )}

                        {row.kind === 'loan' &&
                          expanded.has(row.id) &&
                          !loanOf(row) && (
                            <LoanTermsPlaceholder
                              failed={savedTerms.get(row.id)?.isError ?? false}
                              onRetry={() =>
                                void savedTerms.get(row.id)?.refetch()
                              }
                            />
                          )}
                        {detailLinesOf(row).map((term, li) => {
                          const d = detailsFor(row)
                          if (!d) return null
                          const on = at && sub?.line === li
                          const typing = on && mode === 'insert' && subEdit
                          // Two columns across the grid, each a label and its value.
                          const indent = gutter + 24
                          const half = Math.max(
                            280,
                            Math.floor(
                              (Math.max(room, layout.width) - indent) / 2,
                            ),
                          )
                          const label = 104
                          const valueLeft = (c: number) =>
                            indent + c * half + label
                          const valueWidth = Math.min(320, half - label - 8)
                          const active = on
                            ? term.cells.at(sub.cell)
                            : undefined
                          return (
                            <div
                              key={term.cells
                                .map(
                                  (c) =>
                                    `${c.key}${(c as LoanCell).rate ?? ''}`,
                                )
                                .join('-')}
                              // The menu acts on its account, from this line.
                              data-row-id={row.id}
                              data-detail={li}
                              className={cn(
                                'relative border-b border-rule/40 bg-card/40 text-sm leading-normal',
                                standard && 'cursor-text',
                              )}
                              style={{ height: ROW_HEIGHT }}
                              onMouseDown={(e) => {
                                const el = e.target as HTMLElement
                                // The cell editor's own clicks (its list, its
                                // calendar, the caret) are its own.
                                if (el.closest('[data-cell-editor]')) return
                                const cell =
                                  el.closest<HTMLElement>('[data-cell]')
                                e.preventDefault()
                                // Right clicks are the context menu's.
                                if (e.button !== 0) return
                                if (!finishEditing()) return
                                const target = {
                                  row: index,
                                  line: li,
                                  cell: Number(cell?.dataset.cell ?? 0),
                                }
                                // A double click edits the cell, as on any
                                // line; in standard mode a click does, the
                                // caret where it was.
                                if ((standard || e.detail === 2) && cell) {
                                  setCursor((c) => ({ ...c, row: index }))
                                  setSub({
                                    line: target.line,
                                    cell: target.cell,
                                  })
                                  setCaretPoint(
                                    standard
                                      ? { x: e.clientX, y: e.clientY }
                                      : null,
                                  )
                                  startSubEdit(false, target)
                                  return
                                }
                                setCursor((c) => ({ ...c, row: index }))
                                setSub({ line: target.line, cell: target.cell })
                                gridRef.current?.focus({ preventScroll: true })
                              }}
                            >
                              {on && (
                                <div
                                  aria-hidden
                                  className="pointer-events-none absolute inset-0 bg-accent/50"
                                />
                              )}
                              <span
                                aria-hidden
                                className="absolute inset-y-0 border-l-2 border-kraft/60"
                                style={{ left: gutter }}
                              />
                              {term.cells.map((cell, c) => (
                                <span
                                  key={c}
                                  data-cell={c}
                                  className="absolute inset-y-0 flex items-center"
                                  style={{
                                    left: indent + c * half,
                                    width: half,
                                  }}
                                >
                                  <span
                                    className="shrink-0 truncate pr-2 text-xs text-muted-foreground"
                                    style={{ width: label }}
                                  >
                                    {cell.label}
                                  </span>
                                  <span
                                    className={cn(
                                      'flex min-w-0 items-center gap-1 px-2 whitespace-nowrap',
                                      d.numeric(cell) && 'font-mono',
                                      d.locked(cell) && 'text-muted-foreground',
                                      d.alarm?.(cell) && 'text-destructive',
                                    )}
                                  >
                                    <span className="truncate">
                                      {(d.numeric(cell) === 'amount'
                                        ? groupAmountText(d.text(cell))
                                        : d.text(cell)) || (
                                        <span className="text-muted-foreground/60">
                                          {d.placeholder(cell)}
                                        </span>
                                      )}
                                    </span>
                                  </span>
                                </span>
                              ))}
                              {on && !typing && (
                                <div
                                  aria-hidden
                                  className="pointer-events-none absolute top-0 z-10 border-2 border-kraft/40 group-focus:border-kraft"
                                  style={{
                                    left: valueLeft(sub.cell),
                                    width: valueWidth,
                                    height: ROW_HEIGHT,
                                  }}
                                />
                              )}
                              {typing && active && (
                                <div
                                  data-cell-editor
                                  className="absolute top-0 z-30"
                                  style={{
                                    left: valueLeft(sub.cell),
                                    width: valueWidth,
                                  }}
                                >
                                  <div>
                                    <CellEditor
                                      inputRef={inputRef}
                                      value={edit}
                                      label={active.label}
                                      numeric={
                                        d.numeric(active) === 'amount'
                                          ? 'amount'
                                          : d.numeric(active)
                                            ? 'date'
                                            : undefined
                                      }
                                      width={valueWidth}
                                      options={
                                        feed.waiting ? [] : editOptions()
                                      }
                                      pick={taken(editOptions())}
                                      caretPoint={caretPoint}
                                      onChange={(value) => {
                                        setEdit(value)
                                        setPick(0)
                                        setNavigated(false)
                                      }}
                                      calendar={
                                        [
                                          'start',
                                          'firstPayment',
                                          'rateFrom',
                                          'openingDate',
                                        ].includes(active.key)
                                          ? {
                                              value: parseDate(edit, now) ?? '',
                                              onPick: (iso) => {
                                                if (commitSub(iso)) endSubEdit()
                                              },
                                            }
                                          : undefined
                                      }
                                      onKeyDown={(e) => {
                                        if (!standard)
                                          return feed.onInsertKeyDown(e, (n) =>
                                            setEdit(
                                              eraseBeforeCaret(
                                                inputRef.current,
                                                edit,
                                                n,
                                              ),
                                            ),
                                          )
                                        if (e.nativeEvent.isComposing) return
                                        if (standardEditKey(e))
                                          e.preventDefault()
                                      }}
                                      onChoose={(i) => {
                                        // A clicked suggestion is taken, as Enter takes it.
                                        if (commitSub(editOptions()[i].value))
                                          endSubEdit()
                                      }}
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        })}
                        {row.kind === 'loan' &&
                          detailLinesOf(row).length > 0 &&
                          loanOf(row) && (
                            <LoanPreviewLine
                              budgetId={budgetId}
                              minorUnits={minorUnits}
                              values={loanOf(row) as LoanFieldValues}
                            />
                          )}
                        {run && (
                          <GroupBranch
                            left={gutter + GROUP_STROKE}
                            last={run.to === index}
                          />
                        )}
                      </div>
                    )
                    return run?.from === index
                      ? [
                          <GroupHead
                            key={`head:${row.id}`}
                            cards={rows.slice(run.from, run.to + 1)}
                            values={cardValues(row)}
                            layout={layout}
                            stroke={gutter + GROUP_STROKE}
                            minorUnits={minorUnits}
                          />,
                          shown,
                        ]
                      : shown
                  })}
                </div>
              </div>
            </div>
          </ContextMenuTrigger>
          {lineMenu()}
        </ContextMenu>
      </div>

      <KeyHelp
        standard={standard}
        extra={accountStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={accountKeys}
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
              selection
                ? `已選 ${selection.to - selection.from + 1} 個 · d 刪除 · x 關閉/開啟 · ? 快捷鍵`
                : standard
                  ? '點格子編輯 · Enter 下一列 · Tab 下一格 · Alt-↑↓ 調整順序 · 右鍵更多動作 · : 指令 · 改完自動儲存'
                  : 'hjkl 移動 · i 編輯 · o 新增 · ddp 調整順序 · x 關閉 · gx 明細 · :w 儲存 · ? 快捷鍵'
            }
          />
        )}
      </div>
    </div>
  )
}

/**
 * Where the stroke of a group's cards runs, from the end of the gutter:
 * under the middle of the head's icon, as the tree lines of the budget page.
 */
const GROUP_STROKE = 11

/**
 * The head over cards sharing a limit: the group's name, the limit and what
 * its cards come to. Not a line: the cursor passes it.
 */
function GroupHead({
  cards,
  values,
  layout,
  stroke,
  minorUnits,
}: {
  cards: Array<AccountRow>
  /** The first card's settings, whose name and limit are the group's. */
  values: CardValues
  layout: Layout
  stroke: number
  minorUnits: number
}) {
  const sum = (of: (r: AccountRow) => number) =>
    formatAmount(
      cards.reduce((n, r) => n + of(r), 0),
      minorUnits,
    )
  const balance = (r: AccountRow) => r.base?.balance ?? r.openingBalance
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  function content(c: AccountColumn): React.ReactNode {
    switch (c) {
      case 'name':
        return (
          <>
            <LayersIcon aria-hidden className="-ml-1 size-3.5 shrink-0" />
            <span className="truncate">{values.groupName}</span>
            <span className="shrink-0 text-muted-foreground/70">
              {cards.length} 張
            </span>
          </>
        )
      case 'balance':
        return sum(balance)
      case 'cleared':
        return sum((r) => r.base?.clearedBalance ?? 0)
      case 'card':
        return values.limit && `共用額度 ${groupAmountText(values.limit)}`
      default:
        return null
    }
  }
  return (
    <div
      role="row"
      className="relative grid border-b border-rule/60 text-xs text-muted-foreground"
      style={{ height: ROW_HEIGHT, gridTemplateColumns: layout.template }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute top-[calc(50%+0.5rem)] -bottom-px w-px bg-muted-foreground/40"
        style={{ left: stroke }}
      />
      <span />
      {/* The limit reaches into 狀態, which a group has none of. */}
      {accountColumns
        .filter((c) => c !== 'status')
        .map((c) => (
          <span
            key={c}
            role="gridcell"
            className={cn(
              cell,
              c === 'name' && 'gap-1.5',
              c === 'card' && 'col-span-2',
              amountColumns.has(c) && 'amount justify-end',
            )}
          >
            {content(c)}
          </span>
        ))}
    </div>
  )
}

/**
 * The stroke tying a card to its group's head, past the settings under it
 * down to the next card, and the branch to the card.
 */
function GroupBranch({ left, last }: { left: number; last: boolean }) {
  const stroke = 'pointer-events-none absolute bg-muted-foreground/40'
  return (
    <>
      <span
        aria-hidden
        className={cn(stroke, 'top-0 w-px', !last && 'bottom-0')}
        style={{ left, height: last ? ROW_HEIGHT / 2 : undefined }}
      />
      <span
        aria-hidden
        className={cn(stroke, 'h-px w-[0.6875rem]')}
        style={{ left, top: ROW_HEIGHT / 2 }}
      />
    </>
  )
}

function AccountLine({
  row,
  index,
  layout,
  state,
  problem,
  minorUnits,
  open,
  grouped,
  foldable,
  onToggle,
  ticked,
  onTick,
  onPick,
}: {
  row: AccountRow
  index: number
  layout: Layout
  state: LineState
  problem: AccountProblem | undefined
  minorUnits: number
  /** Whether the line's details are shown under it. */
  open: boolean
  /** Whether it stands under its group's head, tied to it. */
  grouped: boolean
  /** Whether the line has details to show. */
  foldable: boolean
  onToggle: () => void
  /** Standard mode's tick box: whether it is ticked; null in Vim mode. */
  ticked: boolean | null
  onTick: (shift: boolean) => void
  onPick: (col: number, click: Click) => void
}) {
  const marker = problem
    ? '!'
    : { clean: '', new: '+', changed: '~', deleted: '-', moved: '↕' }[state]
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  const muted = 'text-muted-foreground'
  const balance = row.base ? row.base.balance : row.openingBalance
  const money = (n: number) => formatAmount(n, minorUnits)

  function content(c: AccountColumn, col: number): React.ReactNode {
    const bad = problem?.field === c && 'text-destructive'
    switch (c) {
      case 'name':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'gap-1', grouped && 'pl-7', bad)}
          >
            {foldable && (
              <button
                type="button"
                tabIndex={-1}
                aria-label={`${open ? '收起' : '展開'}${
                  row.kind === 'loan'
                    ? '貸款條件'
                    : row.kind === 'credit_card'
                      ? '帳單設定'
                      : '餘額日期'
                }`}
                aria-expanded={open}
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onToggle()
                }}
                className="-ml-1 shrink-0 text-muted-foreground hover:text-foreground"
              >
                {open ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
              </button>
            )}
            <span className="truncate">{row.name}</span>
            {row.loan && (
              <span className="shrink-0 text-xs text-kraft-ink">條件已改</span>
            )}
            {row.cardEdit && (
              <span className="shrink-0 text-xs text-kraft-ink">設定已改</span>
            )}
          </span>
        )
      case 'kind':
        return (
          <span key={c} data-col={col} className={cn(cell, 'text-xs', bad)}>
            {kindLabel(row.kind)}
          </span>
        )
      case 'onBudget':
        return (
          <span key={c} data-col={col} className={cn(cell, 'text-xs', muted)}>
            {row.onBudget ? '預算內' : '預算外'}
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
              balance < 0 && 'amount-negative',
              bad,
            )}
            title={
              row.base
                ? undefined
                : row.kind === 'credit_card'
                  ? `本期帳單 ${money(-row.openingBilled)} · 未出帳 ${money(row.openingBilled - row.openingBalance)}（${row.openingDate}）`
                  : `期初 ${row.openingDate}`
            }
          >
            {money(balance)}
          </span>
        )
      case 'cleared':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'amount justify-end', muted)}
          >
            {row.base ? money(row.base.clearedBalance) : ''}
          </span>
        )
      case 'card':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'text-xs', muted, bad)}
          >
            {row.kind === 'credit_card'
              ? cardText(cardOf(row, minorUnits)) || '未設定'
              : '—'}
          </span>
        )
      case 'status':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(
              cell,
              'text-xs',
              row.closed ? muted : 'text-positive',
              bad,
            )}
          >
            {row.closed ? '已關閉' : '使用中'}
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
        'relative grid border-b border-rule/60 text-sm leading-normal',
        row.deleted && 'text-muted-foreground line-through',
        row.closed && !row.deleted && 'text-muted-foreground',
        ticked && 'bg-kraft/15',
        ticked !== null && 'cursor-text',
      )}
      style={{ height: ROW_HEIGHT, gridTemplateColumns: layout.template }}
      onMouseDown={(e) => {
        const target = (e.target as HTMLElement).closest<HTMLElement>(
          '[data-col]',
        )
        if (!target) return
        e.preventDefault()
        // Right clicks are the context menu's.
        if (e.button !== 0) return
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
          'flex items-center justify-center gap-1.5 font-mono text-xs',
          problem || state === 'deleted'
            ? 'text-destructive'
            : 'text-kraft-ink',
          ticked !== null && 'cursor-pointer',
        )}
        title={
          problem?.message ??
          (state === 'moved' ? '順序變了（:w 儲存）' : undefined)
        }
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
      {accountColumns.map((c, col) => content(c, col))}
    </div>
  )
}
