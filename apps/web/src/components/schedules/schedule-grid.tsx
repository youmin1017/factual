import { Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowRightLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  PauseIcon,
  RedoIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CommandLine } from '#/components/command-line'
import { StandardBar } from '#/components/standard-bar'
import { Checkbox } from '#/components/ui/checkbox'
import {
  ContextMenu,
  ContextMenuCheckboxItem,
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
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import {
  findCategory,
  formatDate,
  isoDate,
  lineCategoryMode,
  parseDate,
  parseTsv,
  problemMessages,
  rank,
  rankCell,
  toTsv,
} from '#/lib/register'
import {
  fieldEditText,
  fieldLabels,
  fieldNumeric,
  fieldOptions,
  fieldPatch,
  fieldText,
  formFields,
  formText,
  ruleForm,
  ruleOfForm,
} from '#/lib/rule-form'
import { nextOccurrences, writeRRule } from '#/lib/schedule-rule'
import {
  lineAccount,
  managedAmountText,
  managedLabels,
  managedOf,
  managedReason,
  modeLabels,
  newScheduleRow,
  nextOf,
  rowFromSchedule,
  ruleText,
  scheduleAmountText,
  scheduleCellText,
  scheduleCells,
  scheduleColumns,
  scheduleLabels,
  schedulePatch,
  scheduleProblemColumn,
  scheduleStatus,
  schedulesFromCells,
  toScheduleInput,
  validateSchedule,
} from '#/lib/schedules'
import { plainWords, rebaseLines } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, scheduleKeys, scheduleStandard } from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import type { Key, Keymap } from '#/lib/keymap'
import type { Context, PayeeRef } from '#/lib/register'
import type { FieldKey, RuleForm } from '#/lib/rule-form'
import type {
  Schedule,
  ScheduleColumn,
  ScheduleProblem,
  ScheduleRow,
  ScheduleStatus,
} from '#/lib/schedules'
import type { Suggestion } from '../register/cell-editor'

// The schedules page (ADR-084): a grid edited as the register is, saved
// with :w through the batch endpoint, drafts kept locally (ADR-043).

const ROW_HEIGHT = 32
/** The width of a rule line's label (ADR-157). */
const RULE_LABEL = 88
const GUTTER = 28
/** Standard mode's gutter: a tick box beside the marker (ADR-155). */
const STANDARD_GUTTER = 52
const widths: Record<ScheduleColumn, number> = {
  rule: 168,
  next: 96,
  payee: 160,
  note: 160,
  category: 168,
  account: 152,
  outflow: 104,
  inflow: 104,
  estimate: 56,
  mode: 104,
}
const stretch: Partial<Record<ScheduleColumn, number>> = {
  rule: 0.2,
  payee: 0.25,
  note: 0.3,
  category: 0.25,
}

interface Layout {
  lefts: Record<ScheduleColumn, number>
  widths: Record<ScheduleColumn, number>
  template: string
  width: number
}

function layoutOf(room: number, gutter: number): Layout {
  const least = scheduleColumns.reduce((sum, c) => sum + widths[c], gutter)
  const extra = Math.max(0, room - least)
  const lefts = {} as Record<ScheduleColumn, number>
  const sized = {} as Record<ScheduleColumn, number>
  let x = gutter
  for (const c of scheduleColumns) {
    sized[c] = widths[c] + Math.floor(extra * (stretch[c] ?? 0))
    lefts[c] = x
    x += sized[c]
  }
  return {
    lefts,
    widths: sized,
    template: `${gutter}px ${scheduleColumns.map((c) => `${sized[c]}px`).join(' ')}`,
    width: x,
  }
}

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

interface Props {
  budgetId: string
  ctx: Context
  schedules: Array<Schedule>
  payees: Array<PayeeRef>
  keymap: Keymap
  /** Days off, for when occurrences are posted (ADR-087). */
  off: (iso: string) => boolean
  /** Fetches the schedules again (and what posting changed). */
  reload: () => Promise<Array<Schedule>>
  onQuit: () => void
}

const DRAFT_VERSION = 1

function draftKey(budgetId: string): string {
  return `factual:schedules:${budgetId}`
}

function readDraft(key: string): Array<ScheduleRow> {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw) as {
      version?: number
      rows?: Array<ScheduleRow>
    }
    return parsed.version === DRAFT_VERSION && Array.isArray(parsed.rows)
      ? parsed.rows
      : []
  } catch {
    return []
  }
}

function writeDraft(key: string, rows: Array<ScheduleRow>): void {
  try {
    if (rows.length === 0) localStorage.removeItem(key)
    else
      localStorage.setItem(
        key,
        JSON.stringify({ version: DRAFT_VERSION, rows }),
      )
  } catch {
    // Drafts are a convenience (ADR-043).
  }
}

/** Saved schedules by next date (ended ones last). */
function savedRows(schedules: Array<Schedule>): Array<ScheduleRow> {
  return [...schedules]
    .sort((a, b) =>
      (a.nextDate ?? '9999') < (b.nextDate ?? '9999')
        ? -1
        : (a.nextDate ?? '9999') > (b.nextDate ?? '9999')
          ? 1
          : 0,
    )
    .map(rowFromSchedule)
}

function initialRows(
  schedules: Array<Schedule>,
  drafts: Array<ScheduleRow>,
): Array<ScheduleRow> {
  const saved = savedRows(schedules)
  const at = new Map(saved.map((r, i) => [r.id, i]))
  const fresh: Array<ScheduleRow> = []
  for (const d of drafts) {
    const i = at.get(d.id)
    // A new line is laid over its saved self once it has one (standard
    // mode saves as it goes, ADR-155, and it may have changed meanwhile).
    if (i === undefined) {
      if (!d.base) fresh.push(d)
      continue
    }
    saved[i] = { ...d, base: saved[i].base }
  }
  return [...fresh, ...saved]
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(scheduleKeys)

export function ScheduleGrid({
  budgetId,
  ctx,
  schedules,
  payees,
  keymap,
  off,
  reload,
  onQuit,
}: Props) {
  const navigate = useNavigate()
  const key = draftKey(budgetId)
  const [room, setRoom] = useState(0)
  /**
   * Standard mode (ADR-155): a click edits, lines are ticked, a context
   * menu acts on them, and each change is saved as it is made.
   */
  const standard = useStandardMode()
  const layout = layoutOf(room, standard ? STANDARD_GUTTER : GUTTER)
  const columns = scheduleColumns
  const [rows, setRows] = useState<Array<ScheduleRow>>(() =>
    initialRows(schedules, readDraft(key)),
  )
  const [cursor, setCursor] = useState({ row: 0, col: 0 })
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(() =>
    rows.some((r) => scheduleStatus(r) !== 'clean')
      ? { text: '已還原上次未儲存的變更', tone: 'info' }
      : null,
  )
  const [problems, setProblems] = useState<Map<string, ScheduleProblem>>(
    new Map(),
  )
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [bulk, setBulk] = useState(false)
  const [help, setHelp] = useState(false)
  /** Schedules whose rule is shown as lines under their line (ADR-157), by id. */
  const [ruleOpen, setRuleOpen] = useState<ReadonlySet<string>>(new Set())
  /** The cursor on one of those lines: the schedule and the field of the line. */
  const [ruleAt, setRuleAt] = useState<{ id: string; field: FieldKey } | null>(
    null,
  )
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
    undo: Array<Array<ScheduleRow>>
    redo: Array<Array<ScheduleRow>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const yanked = useRef<Array<ScheduleRow>>([])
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
  const statuses: Array<ScheduleStatus> = rows.map(scheduleStatus)
  const dirty = statuses.filter((s) => s !== 'clean').length
  const current = rows.at(cursor.row)
  const currentManaged = current ? managedOf(current) : null
  const column = columns[cursor.col]
  /** The rule line the cursor is on, if it is on one of the cursor's schedule. */
  const ruleField: FieldKey | null =
    ruleAt &&
    current &&
    ruleAt.id === current.id &&
    ruleOpen.has(current.id) &&
    formFields(formOf(current)).includes(ruleAt.field)
      ? ruleAt.field
      : null
  /** Typing into that rule line. */
  const ruleEdit = mode === 'insert' && ruleField !== null
  // Where each schedule's line is: the lines of an open rule push the
  // schedules after it down (ADR-157).
  const tops: Array<number> = []
  let bodyHeight = 0
  for (const r of rows) {
    tops.push(bodyHeight)
    bodyHeight += heightOf(r) * ROW_HEIGHT
  }
  /** Where the cursor's line is: the schedule's, or its rule line's. */
  const cursorTop =
    (tops.at(cursor.row) ?? 0) +
    (ruleField && current
      ? (formFields(formOf(current)).indexOf(ruleField) + 1) * ROW_HEIGHT
      : 0)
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
    writeDraft(
      key,
      rows.filter((r) => scheduleStatus(r) !== 'clean'),
    )
  }, [key, rows])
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

  // Standard mode saves as it goes (ADR-155): a change is saved as soon as
  // no cell is being typed in (the line being typed in waits), and a change
  // made by a button, a key or the menu at once. The same changes are not
  // tried twice.
  useEffect(() => {
    if (!standard || saving || mode === 'command') return
    // A new schedule being set up on its rule lines waits until it is
    // complete, not past it.
    const settingUp =
      ruleField !== null &&
      current !== undefined &&
      !current.base &&
      validateSchedule(current, ctx) !== null
    const except = mode === 'insert' || settingUp ? (current?.id ?? null) : null
    const waiting = rows.filter(
      (r, i) => statuses[i] !== 'clean' && r.id !== except,
    )
    if (waiting.length === 0) return
    const signature = JSON.stringify([waiting, except])
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // The cursor's line kept in view, or the rule line it is on.
  const scroll = useGridScroll(scrollRef, {
    line: cursor.row,
    target:
      ruleField && current
        ? `[data-row-id="${current.id}"] > [data-rule-field="${ruleField}"]`
        : undefined,
  })

  // ---------- buffer changes

  function change(next: Array<ScheduleRow>) {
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

  /** Changes rows by id as one undo step; returns how many changed. */
  function patchRows(
    ids: Array<string>,
    patchOf: (row: ScheduleRow) => Partial<ScheduleRow> | null,
  ): number {
    let next = rows
    const changed: Array<string> = []
    for (const id of ids) {
      const i = next.findIndex((r) => r.id === id)
      // A card's autopay and a loan's payments are read-only (ADR-152).
      if (i < 0 || managedOf(next[i])) continue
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

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(rows)
    // Standard mode saved as it went: the step is laid over what is saved.
    const back = standard ? rebaseLines(prev, rows) : prev
    if (standard) say('已復原')
    setRows(back)
    setCursor((c) => ({ ...c, row: clamp(c.row, back.length) }))
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(rows)
    const forth = standard ? rebaseLines(next, rows) : next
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

  function clamp(row: number, length = rows.length) {
    return Math.max(0, Math.min(row, length - 1))
  }

  function moveTo(row: number, col: number) {
    setRuleAt(null)
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, columns.length - 1)),
    })
  }

  function idsIn({ from, to }: Range): Array<string> {
    return rows.slice(from, to + 1).map((r) => r.id)
  }

  /** The lines of `ids`, in the grid's order. */
  function linesOf(ids: Array<string>): Array<ScheduleRow> {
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

  /** `gx`: the line's account, the card or loan of a read-only line (ADR-152). */
  function openAccount() {
    if (!current) return say('沒有排程', 'error')
    const accountId = lineAccount(current)
    if (!ctx.accounts.has(accountId)) return say('先選擇帳戶', 'error')
    void navigate({
      to: '/b/$budgetId/accounts/$accountId',
      params: { budgetId, accountId },
    })
  }

  /** The account a new line starts in: the cursor's line's, else the first open one. */
  function defaultAccount(): string | undefined {
    return (
      rows.at(cursor.row)?.accountId ??
      [...ctx.accounts.values()].find((a) => !a.closed && a.onBudget)?.id ??
      [...ctx.accounts.values()].find((a) => !a.closed)?.id
    )
  }

  function openRow(at: number) {
    const accountId = defaultAccount()
    if (!accountId) return say('還沒有帳戶：先到「帳戶」新增一個', 'error')
    const row = newScheduleRow(crypto.randomUUID(), accountId)
    const index = Math.max(0, Math.min(at, rows.length))
    change(rows.toSpliced(index, 0, row))
    opened.current = { id: row.id, from: cursor }
    // Its rule's lines open, the first being typed in (ADR-157).
    setRuleOpen((o) => new Set(o).add(row.id))
    setRuleAt({ id: row.id, field: 'freq' })
    setCursor({ row: index, col: columns.indexOf('rule') })
    setEdit(fieldEditText(formOf(row), 'freq'))
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setCaretPoint(null)
    setMode('insert')
    tell(
      '選週期：從清單選或打字；Tab 到下一行，Enter 完成，Ctrl-c 取消',
      '選週期：從清單選或打字；Tab 到下一行，Enter 完成，Esc 取消',
    )
  }

  /**
   * A new line left as it was goes again; `rule` when it was its rule
   * being set, whose lines start from what they show.
   */
  function dropOpened(rule = false): boolean {
    const o = opened.current
    opened.current = null
    if (!o || !current || current.id !== o.id || bulk) return false
    if ((!rule && edit.trim() !== '') || current.base) return false
    if (current.source || current.payee || current.transferTo || current.note)
      return false
    if (current.categoryId || current.amount !== 0) return false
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
   * Marks the lines deleted (gone at once when never saved), or takes the
   * mark off when they all carry it; false when nothing was done.
   */
  function deleteLines(ids: Array<string>): boolean {
    const targets = linesOf(ids)
    if (targets.length === 0) return false
    const kept = targets.map(managedOf).find((m) => m)
    if (kept) {
      say(
        `不能在這裡刪除${managedLabels[kept.kind]}：${managedReason(kept)}`,
        'error',
      )
      return false
    }
    const restore = targets.every((t) => t.deleted)
    const gone = new Set(targets.map((t) => t.id))
    if (!restore)
      yanked.current = targets.map((r) => ({ ...r, deleted: false }))
    const first = rows.findIndex((r) => gone.has(r.id))
    const next = rows.flatMap((r) => {
      if (!gone.has(r.id)) return [r]
      return r.base ? [{ ...r, deleted: !restore }] : []
    })
    change(next)
    setTicked(new Set())
    setCursor((c) => ({ ...c, row: clamp(first, next.length) }))
    if (restore) {
      say(`已取消 ${gone.size} 個排程的刪除標記`)
      return true
    }
    const saved = targets.filter((t) => t.base).length
    tell(
      saved > 0
        ? `已標記刪除 ${saved} 個排程（:w 儲存後才會刪除；已入帳的交易會保留），u 可以復原，p 可以貼上`
        : `已移除 ${targets.length} 個未儲存的排程，u 可以復原`,
      `已刪除 ${targets.length} 個排程${saved > 0 ? '（已入帳的交易會保留）' : ''}，Ctrl-Z 可以復原`,
    )
    return true
  }

  function deleteRange(range: Range) {
    if (deleteLines(idsIn(range)))
      lastChange.current = { op: 'd', lines: range.to - range.from + 1 }
  }

  /**
   * A new line like `row`, starting at its next occurrence: from its own
   * start the server would post again what the original already posted.
   */
  function copyOf(row: ScheduleRow): ScheduleRow {
    const next = nextOf(row, today, off)
    return {
      ...row,
      id: crypto.randomUUID(),
      base: null,
      deleted: false,
      start: next?.nominal ?? row.start,
    }
  }

  /** Keeps the lines for `p` (a card's autopay and a loan's payments not). */
  function yankLines(ids: Array<string>): Array<ScheduleRow> {
    const picked = linesOf(ids).filter((r) => !managedOf(r))
    if (picked.length === 0) {
      say('信用卡自動扣款和貸款還款不能複製', 'error')
      return []
    }
    yanked.current = picked
    say(`已複製 ${picked.length} 個排程（p 貼上）`)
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
    const text = toTsv(scheduleCells(picked, ctx, (r) => nextOf(r, today, off)))
    copiedText.current = text
    if (clipboard) clipboard.setData('text/plain', text)
    else
      navigator.clipboard
        .writeText(text)
        .catch(() => say('無法寫入剪貼簿', 'error'))
  }

  /** Puts copies of the lines right after the last of them (Ctrl-D). */
  function duplicateLines(ids: Array<string>) {
    const picked = linesOf(ids).filter((r) => !managedOf(r) && !r.deleted)
    if (picked.length === 0)
      return say('沒有可以複製的排程（信用卡自動扣款和貸款還款不能複製）')
    const copies = picked.map((r) => ({ ...copyOf(r), paused: false }))
    const last = rows.indexOf(picked[picked.length - 1])
    change(rows.toSpliced(last + 1, 0, ...copies))
    setCursor((c) => ({ ...c, row: last + 1 }))
    setTicked(new Set())
    say(`已複製成 ${copies.length} 個新的排程（u 可以復原）`)
  }

  /**
   * Pastes spreadsheet lines as new schedules after the cursor's line
   * (`schedulesFromCells`); the page's own copy pastes the lines themselves.
   */
  function pasteText(text: string) {
    if (text === copiedText.current && yanked.current.length > 0)
      return paste(true)
    const accountId = defaultAccount()
    if (!accountId) return say('還沒有帳戶：先到「帳戶」新增一個', 'error')
    const { rows: made, problems: bad } = schedulesFromCells(
      parseTsv(text),
      ctx,
      today,
      () => newScheduleRow(crypto.randomUUID(), accountId),
    )
    const note = bad.length
      ? `；第 ${bad.map((b) => b.line).join('、')} 行沒有貼上（${bad[0].message}）`
      : ''
    if (made.length === 0)
      return say(
        bad.length ? `沒有貼上${note.slice(1)}` : '剪貼簿裡沒有排程',
        'error',
      )
    const index = rows.length === 0 ? 0 : cursor.row + 1
    change(rows.toSpliced(index, 0, ...made))
    setCursor((c) => ({ ...c, row: index }))
    say(
      `已貼上 ${made.length} 個排程${note}（u 可以復原）`,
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
        '還沒有複製任何排程（yy，或 V 選取後按 y）',
        '還沒有複製任何排程：先勾選或在一行上按右鍵複製',
      )
    }
    const copies = yanked.current.map(copyOf)
    const index = rows.length === 0 ? 0 : cursor.row + (after ? 1 : 0)
    change(rows.toSpliced(index, 0, ...copies))
    setCursor((c) => ({ ...c, row: index }))
    lastChange.current = { op: after ? 'p' : 'P', lines: 1 }
    if (copies.length > 1) say(`已貼上 ${copies.length} 個排程`)
  }

  function repeat() {
    const last = lastChange.current
    if (!last) return say('沒有可以重複的動作')
    if (last.op === 'd') {
      return deleteRange({ from: cursor.row, to: cursor.row + last.lines - 1 })
    }
    paste(last.op === 'p')
  }

  function setPaused(ids: Array<string>, paused: boolean) {
    const lines = linesOf(ids)
    const kept = lines.map(managedOf).find((m) => m)
    if (kept && lines.every(managedOf)) return say(managedReason(kept), 'error')
    const n = patchRows(ids, (r) => (r.deleted ? null : { paused }))
    say(
      n === 0
        ? paused
          ? '選取的排程都已暫停'
          : '選取的排程都沒有暫停'
        : `已${paused ? '暫停' : '恢復'} ${n} 個排程（:w 儲存）`,
    )
  }

  // ---------- visual mode

  function startVisual(from: number, to: number) {
    if (rows.length === 0) return say('沒有排程，按 o 新增一個')
    setAnchor(clamp(from))
    setCursor((c) => ({ ...c, row: clamp(to) }))
    setMessage(null)
    setMode('visual')
  }

  function endVisual() {
    lastVisual.current = { anchor, row: cursor.row }
    setBulk(false)
    setMode('normal')
  }

  /** Ticks or clears 預估 on lines: estimated amounts post marked for review (ADR-085). */
  function toggleEstimate(ids: Array<string>) {
    const lines = linesOf(ids).filter((r) => !r.deleted)
    const on = !lines.every((r) => r.estimate)
    const n = patchRows(ids, (r) => (r.deleted ? null : { estimate: on }))
    if (n > 0)
      say(
        on
          ? `${n} 個排程的金額是預估：入帳時標成待確認（:w 儲存）`
          : `${n} 個排程的金額不是預估了（:w 儲存）`,
      )
  }

  function changeSelection(range: Range) {
    if (column === 'estimate') {
      endVisual()
      return toggleEstimate(idsIn(range))
    }
    if (column === 'rule' || column === 'next') {
      return say('週期和下次要一個一個改', 'error')
    }
    const usable = rows
      .slice(range.from, range.to + 1)
      .filter((r) => !r.deleted && !managedOf(r))
    if (usable.length === 0) {
      return say('選取的排程都已標記刪除，或是唯讀的', 'error')
    }
    setEdit('')
    setPick(0)
    setNavigated(false)
    setBulk(true)
    setRuleAt(null)
    setMode('insert')
    say(
      `輸入的${scheduleLabels[column]}會套用到 ${usable.length} 個排程；Enter 套用，沒輸入就按 Esc 取消`,
    )
  }

  function commitBulk(text: string, cancelIfEmpty: boolean): boolean {
    if (!selection) return true
    if (cancelIfEmpty && text.trim() === '') {
      endVisual()
      say('沒有輸入，未修改任何排程')
      return true
    }
    let error = ''
    let skipped = 0
    const changed = patchRows(idsIn(selection), (row) => {
      if (row.deleted) {
        skipped++
        return null
      }
      const patch = schedulePatch(
        row,
        column,
        text,
        ctx,
        today,
        nextOf(row, today, off)?.nominal,
      )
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
    lastVisual.current = { anchor, row: cursor.row }
    setBulk(false)
    setCursor((c) => ({ ...c, row: selection.from }))
    say(
      `已修改 ${changed} 個排程的${scheduleLabels[column]}${
        skipped > 0 ? `，略過 ${skipped} 個` : ''
      }${error ? `（${error}）` : ''}`,
      error ? 'error' : 'info',
    )
    return true
  }

  // ---------- cells

  function editable(row: ScheduleRow, col: ScheduleColumn): string | null {
    const managed = managedOf(row)
    if (managed) return managedReason(managed)
    if (row.deleted)
      return standard
        ? '這個排程已刪除，按 Ctrl-Z 復原'
        : '這個排程已標記刪除，按 u 復原或 dd 取消'
    if (
      col === 'category' &&
      lineCategoryMode(row.accountId, row.transferTo, ctx) === 'none'
    ) {
      return '這個排程不需要類別'
    }
    return null
  }

  function startInsertAt(index: number, colIndex: number, clear = false) {
    const row = rows.at(index)
    const col = columns[colIndex]
    if (!row) return say('沒有排程，按 o 新增一個')
    const reason = editable(row, col)
    if (reason) return say(reason, 'error')
    // Whether the amount is an estimate is ticked, not typed (ADR-107).
    if (col === 'estimate') {
      setCursor({ row: index, col: colIndex })
      return toggleEstimate([row.id])
    }
    // The rule is edited in its lines under the line (ADR-157): they open,
    // the one the cursor is on (or the first) being typed in.
    if (col === 'rule') {
      const field = ruleAt?.id === row.id ? ruleAt.field : 'freq'
      return startRuleEdit(index, field, clear ? '' : undefined)
    }
    setBulk(false)
    setEdit(
      clear ? '' : scheduleCellText(row, col, ctx, nextOf(row, today, off)),
    )
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setMode('insert')
  }

  // ---------- the rule's lines (ADR-157)

  /** A schedule's rule as fields; a new one's starts as monthly on today's day. */
  function formOf(row: ScheduleRow): RuleForm {
    const day = Number(today.slice(8, 10))
    const fresh = day > 28 ? '每月最後一天' : `每月 ${day} 日`
    const form =
      (row.rule ? ruleForm(ruleText(row), row.start, today) : null) ??
      ruleForm(fresh, row.start, today)
    if (!form) throw new Error('a monthly rule does not read back')
    return form
  }

  /** How many lines a schedule takes: its own, and its rule's when open. */
  function heightOf(row: ScheduleRow): number {
    // The fields, and the dates they give.
    return ruleOpen.has(row.id) ? formFields(formOf(row)).length + 2 : 1
  }

  /** Opens or closes a schedule's rule lines (za, the arrow). */
  function toggleRule(index: number, show?: boolean) {
    const row = rows.at(index)
    if (!row) return
    const open = show ?? !ruleOpen.has(row.id)
    setRuleOpen((o) => {
      const next = new Set(o)
      if (open) next.add(row.id)
      else next.delete(row.id)
      return next
    })
    if (!open && ruleAt?.id === row.id) setRuleAt(null)
  }

  /** Starts typing into a rule line, its lines opened; `first` starts it with what was typed. */
  function startRuleEdit(index: number, field: FieldKey, first?: string) {
    const row = rows.at(index)
    if (!row) return
    const reason = editable(row, 'rule')
    if (reason) return say(reason, 'error')
    setRuleOpen((o) => new Set(o).add(row.id))
    setRuleAt({ id: row.id, field })
    setCursor({ row: index, col: columns.indexOf('rule') })
    setEdit(first ?? fieldEditText(formOf(row), field))
    setPick(0)
    setNavigated(false)
    setBulk(false)
    setMode('insert')
  }

  /** The rule with the cursor's rule line set to `text`; null (and a message) when it cannot be. */
  function commitRule(text: string): ScheduleRow | null {
    if (!current || !ruleField) return null
    opened.current = null
    const next = fieldPatch(formOf(current), ruleField, text, today)
    if (typeof next === 'string') {
      say(next, 'error')
      return null
    }
    const patch = schedulePatch(current, 'rule', formText(next), ctx, today)
    if (typeof patch === 'string') {
      say(patch, 'error')
      return null
    }
    const row = { ...current, ...patch }
    if (JSON.stringify(row) !== JSON.stringify(current)) {
      change(rows.with(cursor.row, row))
      clearProblems([current.id])
    }
    setMessage(null)
    return row
  }

  /** Keeps the rule line and goes on to the next or previous one (Tab), or stays. */
  function finishRule(move: 'stay' | 'next' | 'prev'): boolean {
    const field = ruleField
    const row = commitRule(chosenText())
    if (!row || !field) return false
    const fields = formFields(formOf(row))
    const at = fields.indexOf(field) + (move === 'next' ? 1 : -1)
    const to = at >= 0 ? fields.at(at) : undefined
    if (move === 'stay' || at < 0 || !to) {
      setMode('normal')
      return true
    }
    setRuleAt({ id: row.id, field: to })
    setEdit(fieldEditText(formOf(row), to))
    setCaretPoint(null)
    setPick(0)
    setNavigated(false)
    return true
  }

  /** Moves `n` lines down (up when negative), through the rule lines of open schedules. */
  function stepLines(n: number): number {
    let r = cursor.row
    let f: FieldKey | null = ruleField
    const fieldsOf = (i: number) => {
      const row = rows.at(i)
      return row && ruleOpen.has(row.id) ? formFields(formOf(row)) : []
    }
    for (let i = 0; i < Math.abs(n); i++) {
      const fields = fieldsOf(r)
      if (n > 0) {
        const at = f === null ? -1 : fields.indexOf(f)
        if (at + 1 < fields.length) f = fields[at + 1]
        else if (r < rows.length - 1) {
          r++
          f = null
        }
      } else if (f !== null) {
        const at = fields.indexOf(f)
        f = at > 0 ? fields[at - 1] : null
      } else if (r > 0) {
        r--
        f = fieldsOf(r).at(-1) ?? null
      }
    }
    const row = rows.at(r)
    setCursor((c) => ({
      row: r,
      col: f !== null ? columns.indexOf('rule') : c.col,
    }))
    setRuleAt(f !== null && row ? { id: row.id, field: f } : null)
    return r
  }

  function openAccounts(except: string | null) {
    return [...ctx.accounts.values()].filter(
      (a) => a.id !== except && !a.closed,
    )
  }

  function suggestions(): Array<Suggestion> {
    if (mode !== 'insert' || !current) return []
    // A rule line's choices: picked from the list (ADR-107).
    if (ruleField) {
      const choices = fieldOptions(ruleField)
      if (!choices) return []
      const own = fieldEditText(formOf(current), ruleField)
      return rankCell(choices, edit, own, (o) => o.label).map((o) => ({
        value: o.value,
        label: o.label,
      }))
    }
    // The cell's own text, while nothing has been typed over it: every
    // option is offered, that one first.
    const own = bulk
      ? null
      : scheduleCellText(current, column, ctx, nextOf(current, today, off))
    switch (column) {
      case 'account':
        return rankCell(
          openAccounts(current.transferTo).map((a) => ({
            value: a.name,
            label: a.name,
            hint: a.onBudget ? '預算內' : '預算外',
          })),
          edit,
          own,
          (a) => a.value,
        )
      case 'payee': {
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
        return edit
          ? rankCell([...named, ...transfers], edit, own, (s) => s.value)
          : []
      }
      case 'category':
        return rankCell(
          [...ctx.categories.values()].filter(
            (c) => !c.isSystem && !c.archived,
          ),
          edit,
          own,
          (c) => c.path,
        ).map((c) => ({
          value: c.path,
          label: c.path,
          hint: c.kind === 'income' ? '收入' : undefined,
        }))
      case 'mode':
        return Object.values(modeLabels).map((label) => ({
          value: label,
          label,
        }))
      default:
        return []
    }
  }

  function chosenText(): string {
    const options = suggestions()
    if (options.length === 0) return edit
    const highlighted = options[Math.min(pick, options.length - 1)].value
    if (navigated) return highlighted
    if (ruleField) {
      const typed = edit.trim()
      const named = options.find((o) => o.value === typed || o.label === typed)
      if (named) return named.value
      // Days are typed as well as picked: 一、三、五.
      return ruleField === 'weekdays' && typed ? edit : highlighted
    }
    if (edit === '') return column === 'account' ? highlighted : edit
    if (column === 'category') {
      return findCategory(edit, ctx.categories.values()) ? edit : highlighted
    }
    if (column === 'account' || column === 'mode') {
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

  function takenIndex(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    if (ruleField) return options.findIndex((o) => o.value === chosenText())

    const text = chosenText()
    const value =
      column === 'category'
        ? (findCategory(text, ctx.categories.values())?.path ?? text)
        : text
    return options.findIndex((o) => o.value === value)
  }

  function commitCell(text: string, cancelIfEmpty = false): ScheduleRow | null {
    if (!current) return null
    if (bulk) return commitBulk(text, cancelIfEmpty) ? current : null
    opened.current = null
    const patch = schedulePatch(
      current,
      column,
      text,
      ctx,
      today,
      nextOf(current, today, off)?.nominal,
    )
    if (typeof patch === 'string') {
      say(patch, 'error')
      return null
    }
    const next = { ...current, ...patch }
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      change(rows.with(cursor.row, next))
      clearProblems([current.id])
    }
    // A known payee brings the category it was last used with.
    if (column === 'payee' && !next.transferTo && !next.categoryId) {
      const known = payees.find((p) => p.name === next.payee)
      if (
        known?.lastCategoryId &&
        lineCategoryMode(next.accountId, null, ctx) === 'required'
      ) {
        const withCategory = { ...next, categoryId: known.lastCategoryId }
        setRows((rs) => rs.with(cursor.row, withCategory))
        setMessage(null)
        return withCategory
      }
    }
    setMessage(null)
    return next
  }

  /** Keeps the cell and goes on; false when what was typed cannot be kept. */
  function finishCell(move: 'stay' | 'next' | 'prev'): boolean {
    const row = commitCell(chosenText())
    if (!row) return false
    if (move === 'stay' || bulk) {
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
    // Standard mode: the rule and 預估 are not typed (their own editor, a tick).
    if (standard && (columns[col] === 'rule' || columns[col] === 'estimate')) {
      setMode('normal')
      setCursor((c) => ({ ...c, col }))
      return true
    }
    setCursor((c) => ({ ...c, col }))
    setEdit(scheduleCellText(row, columns[col], ctx, nextOf(row, today, off)))
    setCaretPoint(null)
    setPick(0)
    setNavigated(false)
    return true
  }

  // ---------- saving and the server's own actions

  function messageFor(code: string, fallback: string): string {
    if (problemMessages[code]) return problemMessages[code]
    const known = errorCodeMessage(code)
    return known === '發生未知錯誤' ? fallback : known
  }

  /**
   * Saves the buffer (:w). Standard mode saves as it goes (ADR-155): it
   * leaves out `except`, the line being typed in, and lines with problems,
   * which wait until they are fixed, as does anything changed meanwhile.
   */
  async function save(except: string | null = null): Promise<boolean> {
    const found = new Map<string, ScheduleProblem>()
    for (const row of rows) {
      if (row.id === except || scheduleStatus(row) === 'clean') continue
      const p = validateSchedule(row, ctx)
      if (p) found.set(row.id, p)
    }
    if (found.size > 0) {
      reportProblems(found)
      if (!standard) return false
    }
    const held = (r: ScheduleRow) => r.id === except || found.has(r.id)
    const upserts = rows
      .filter((r) => !held(r) && !r.deleted && scheduleStatus(r) !== 'clean')
      .map(toScheduleInput)
    const deletes = rows
      .filter((r) => !held(r) && r.deleted && r.base)
      .map((r) => r.id)
    if (upserts.length === 0 && deletes.length === 0) {
      if (found.size > 0) return false
      if (!standard) say('沒有需要儲存的變更')
      return true
    }
    // What was sent, to tell it from what changed while it was out.
    const sent = new Map(
      rows
        .filter((r) => !held(r) && scheduleStatus(r) !== 'clean')
        .map((r) => [r.id, JSON.stringify(r)]),
    )
    setSaving(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/schedules/batch',
        { params: { path: { budgetId } }, body: { upserts, deletes } },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const fromServer = new Map<string, ScheduleProblem>()
        for (const p of error.errors) {
          fromServer.set(p.id, {
            field: scheduleProblemColumn(p.field),
            message: messageFor(p.code, p.message),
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
        // Lines still unsaved (the one typed in, those with problems, and
        // any changed meanwhile) are laid over what was saved, in the order
        // the page had them; undo keeps working (rebaseLines).
        const lines = latest.current
        const left = lines.filter(
          (r) =>
            scheduleStatus(r) !== 'clean' &&
            sent.get(r.id) !== JSON.stringify(r),
        )
        const place = new Map(lines.map((r, i) => [r.id, i]))
        const next = initialRows(fresh, left).toSorted(
          (a, b) =>
            (place.get(a.id) ?? lines.length) -
            (place.get(b.id) ?? lines.length),
        )
        setRows(next)
        setProblems(found)
        setCursor((c) => {
          const at = lines[c.row]?.id
          const i = next.findIndex((r) => r.id === at)
          return { ...c, row: i >= 0 ? i : clamp(c.row, next.length) }
        })
        setSavedAt(Date.now())
        if (data.posted > 0) say(`已入帳 ${data.posted} 筆到期的交易`)
        return true
      }
      const next = savedRows(fresh)
      writeDraft(key, [])
      history.current = { undo: [], redo: [] }
      setRows(next)
      setProblems(new Map())
      setCursor((c) => ({ ...c, row: clamp(c.row, next.length) }))
      say(
        `已儲存：${data.upserted} 個新增或修改，${data.deleted} 個刪除${
          data.posted > 0 ? `；已入帳 ${data.posted} 筆到期的交易` : ''
        }`,
      )
      return true
    } catch {
      say('無法連線至伺服器；變更仍保留在草稿裡', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  function reportProblems(found: Map<string, ScheduleProblem>): false {
    setProblems(found)
    const first = rows.findIndex((r) => found.has(r.id))
    const p = found.get(rows[first]?.id ?? '')
    // Standard mode saved by itself: the problem stays on its line, the
    // cursor where the user went.
    if (standard) {
      say(
        `${found.size} 個排程還沒儲存：${p?.message ?? ''}（改好就會儲存）`,
        'error',
      )
      return false
    }
    if (first >= 0) {
      const col = p?.field ? columns.indexOf(p.field) : -1
      setCursor({ row: first, col: col >= 0 ? col : cursor.col })
    }
    say(`${found.size} 個排程有問題，沒有儲存：${p?.message ?? ''}`, 'error')
    return false
  }

  /** After a change made on the server: saved lines take the fresh copy, drafts stay. */
  async function refresh() {
    const fresh = await reload()
    const byId = new Map(fresh.map((s) => [s.id, s]))
    setRows((rs) => {
      const kept = rs.flatMap((r) => {
        const s = byId.get(r.id)
        if (!r.base) return [r]
        if (!s) return []
        return scheduleStatus(r) === 'clean'
          ? [rowFromSchedule(s)]
          : [{ ...r, base: s }]
      })
      const known = new Set(kept.map((r) => r.id))
      return [...kept, ...savedRows(fresh.filter((s) => !known.has(s.id)))]
    })
  }

  /** The line a skip or unskip acts on: saved and unchanged. */
  function savedLine(): ScheduleRow | null {
    if (!current) {
      say('沒有排程', 'error')
      return null
    }
    if (!current.base || scheduleStatus(current) !== 'clean') {
      tell(
        '先 :w 儲存這個排程',
        '這個排程還沒儲存：填好有問題的欄位就會儲存',
        'error',
      )
      return null
    }
    return current
  }

  async function skipNext() {
    const row = savedLine()
    if (!row?.base) return
    const occurrence = row.base.nextOccurrence
    if (!occurrence) return say('這個排程已經沒有下一期', 'error')
    const { error } = await api.POST(
      '/budgets/{budgetId}/schedules/{scheduleId}/skips',
      {
        params: { path: { budgetId, scheduleId: row.id } },
        body: { occurrence },
      },
    )
    if (error) return say(messageFor(error.code, error.message), 'error')
    await refresh()
    say(`已略過 ${formatDate(occurrence)} 這一期（:unskip 取消）`)
  }

  async function unskip(arg: string) {
    const row = savedLine()
    if (!row?.base) return
    const skips = row.base.skips
    if (skips.length === 0) return say('這個排程沒有略過的期數', 'error')
    let occurrence = skips.at(-1) ?? ''
    if (arg) {
      const date = parseDate(arg, now)
      if (!date || !skips.includes(date)) {
        return say(
          `沒有略過「${arg}」這一期；略過的有 ${skips.map((s) => formatDate(s)).join('、')}`,
          'error',
        )
      }
      occurrence = date
    }
    const { error } = await api.DELETE(
      '/budgets/{budgetId}/schedules/{scheduleId}/skips/{occurrence}',
      { params: { path: { budgetId, scheduleId: row.id, occurrence } } },
    )
    if (error) return say(messageFor(error.code, error.message), 'error')
    await refresh()
    say(`已恢復 ${formatDate(occurrence)} 這一期`)
  }

  function discard() {
    const fresh = savedRows(schedules)
    writeDraft(key, [])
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
      if (await save()) onQuit()
    } else if (cmd === 'q') {
      if (dirty > 0)
        say(
          `還有 ${dirty} 個排程未儲存（:w 儲存，:q! 離開並保留草稿）`,
          'error',
        )
      else onQuit()
    } else if (cmd === 'q!') {
      onQuit()
    } else if (cmd === 'e!') {
      discard()
    } else if (cmd === 'pause') {
      setPaused(ids, true)
    } else if (cmd === 'resume') {
      setPaused(ids, false)
    } else if (cmd === 'skip') {
      await skipNext()
    } else if (cmd === 'unskip' || cmd.startsWith('unskip ')) {
      await unskip(cmd.slice('unskip'.length).trim())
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
      // On a rule line dd would take the whole schedule: it says so instead.
      if (op === 'dd' && ruleField)
        return done(() =>
          say('週期的設定行不能刪；要刪整個排程，回到排程那一列再 dd'),
        )
      if (op === 'dd') return done(() => deleteRange(counted))
      if (op === 'yy') return done(() => yank(counted))
      if (op === 'gx') return done(openAccount)
      if (op === 'za' || op === 'zo' || op === 'zc')
        return done(() =>
          toggleRule(cursor.row, op === 'za' ? undefined : op === 'zo'),
        )
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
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
      // Through the rule lines of open schedules, outside visual mode.
      case 'j':
      case '<Down>':
        return done(() =>
          visual ? moveTo(cursor.row + count, cursor.col) : stepLines(count),
        )
      case 'k':
      case '<Up>':
        return done(() =>
          visual ? moveTo(cursor.row - count, cursor.col) : stepLines(-count),
        )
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
          if (to !== null) moveTo(to, cursor.col)
        })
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
        case 'c':
        case 's':
          return done(() => changeSelection(range))
        default:
          pending.current = { count: '', op: '' }
          return false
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
        if (ruleField) finishRule('next')
        else finishCell('next')
        return true
      case '<S-Tab>':
        if (ruleField) finishRule('prev')
        else finishCell('prev')
        return true
      case '<CR>':
        if (ruleField) finishRule('stay')
        else finishCell('stay')
        return true
      case '<Esc>': {
        // A rule line keeps what it shows, as the rule editor did.
        if (ruleField) {
          finishRule('stay')
          return true
        }
        if (dropOpened()) return true
        const text = navigated ? chosenText() : edit
        if (commitCell(text, true)) setMode('normal')
        return true
      }
      case '<C-c>':
        if (dropOpened(ruleField !== null)) return true
        if (bulk) endVisual()
        setMode('normal')
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (ruleField ? finishRule('stay') : commitCell(edit)) {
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

  /** Keeps what is typed in the cell or a rule line; false when it cannot. */
  function leaveCell(): boolean {
    if (mode !== 'insert') return true
    const kept = ruleEdit ? commitRule(chosenText()) : commitCell(chosenText())
    if (!kept) return false
    setMode('normal')
    return true
  }

  /** A click on a rule line under schedule `index`: it edits there (standard mode at once). */
  function pickRuleLine(index: number, field: FieldKey, click: Click) {
    if (!leaveCell()) return
    if (mode === 'visual') endVisual()
    setMode('normal')
    const row = rows.at(index)
    if (!row) return
    setCursor({ row: index, col: columns.indexOf('rule') })
    setRuleAt({ id: row.id, field })
    gridRef.current?.focus({ preventScroll: true })
    if (!standard && !click.enter) return
    setCaretPoint({ x: click.x, y: click.y })
    startRuleEdit(index, field)
  }

  /** A click on a cell. */
  function pickCell(index: number, col: number, click: Click) {
    if (standard) {
      if (!leaveCell()) return
      setCursor({ row: index, col })
      if (click.extend) return tickRange(tickFrom.current, index)
      if (click.toggle) return toggleTick(index)
      tickFrom.current = index
      // The rule is not typed: a click opens or closes its lines (ADR-157).
      if (columns[col] === 'rule') {
        if (!ruleOpen.has(rows[index].id)) {
          toggleRule(index, true)
          setRuleAt({ id: rows[index].id, field: 'freq' })
        } else toggleRule(index, false)
        return
      }
      // A click edits the cell at once, the caret where it was.
      setCaretPoint({ x: click.x, y: click.y })
      startInsertAt(index, col)
      return
    }
    if (
      mode === 'insert' &&
      !(ruleEdit ? commitRule(chosenText()) : commitCell(edit))
    )
      return
    if (click.extend) {
      if (mode !== 'visual') setAnchor(cursor.row)
      setMode('visual')
      setCursor({ row: index, col })
      gridRef.current?.focus({ preventScroll: true })
      return
    }
    if (mode === 'visual') endVisual()
    setMode('normal')
    setCursor({ row: index, col })
    if (click.enter) startInsertAt(index, col)
  }

  /** Starts editing the cursor's cell from the keyboard. */
  function editHere(first?: string) {
    setCaretPoint(null)
    if (column === 'rule')
      return startRuleEdit(cursor.row, ruleField ?? 'freq', first)
    startInsertAt(cursor.row, cursor.col, first !== undefined)
    if (first !== undefined) setEdit(first)
  }

  /** Ordinary keys on the grid in standard mode; false leaves them to the browser. */
  function standardKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    const page = scroll.page()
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
      case 'ArrowUp': {
        const by = e.key === 'ArrowDown' ? 1 : -1
        if (e.shiftKey) step(cursor.row + by)
        // Through the rule lines of open schedules.
        else tickFrom.current = stepLines(by)
        return true
      }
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
        if (ruleField) say('週期的設定行不能刪；要刪整個排程，回到排程那一列')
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

  /** Keys in the cell editor in standard mode. */
  function standardEditKey(e: React.KeyboardEvent): boolean {
    const options = suggestions()
    const ctrl = e.ctrlKey || e.metaKey
    if (ruleField) return standardRuleKey(e, options.length > 0)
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
        if (finishCell('stay')) moveTo(cursor.row + (down ? 1 : -1), cursor.col)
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

  /** Keys in a rule line's editor in standard mode, as in any cell. */
  function standardRuleKey(e: React.KeyboardEvent, listed: boolean): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      if (finishRule('stay')) {
        tried.current = ''
        void save()
      }
      return true
    }
    if (ctrl || e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const by = e.key === 'ArrowDown' ? 1 : -1
        if (listed) return runInsert(by > 0 ? '<Down>' : '<Up>')
        if (finishRule('stay')) stepLines(by)
        return true
      }
      case 'Tab':
        finishRule(e.shiftKey ? 'prev' : 'next')
        return true
      // Enter keeps the line and goes to the one below.
      case 'Enter':
        if (finishRule('stay')) stepLines(1)
        return true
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
    setCursor((c) => ({ row: index, col: Number.isNaN(col) ? c.col : col }))
  }

  /** The context menu's items, on what `targetIds()` names. */
  function lineMenu() {
    const ids = targetIds()
    const chosen = linesOf(ids)
    const n = chosen.length
    const one = n === 1 ? chosen[0] : null
    const editableLines = chosen.filter((r) => !managedOf(r))
    const live = editableLines.filter((r) => !r.deleted)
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
          disabled={editableLines.length === 0}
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
          複製成新排程{keys('yyp', 'Ctrl-D')}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={act(() => openRow(rows.length === 0 ? 0 : cursor.row + 1))}
        >
          新增排程{keys('o')}
        </ContextMenuItem>
        {live.length > 0 && (
          <>
            <ContextMenuSeparator />
            {live.some((r) => !r.paused) ? (
              <ContextMenuItem onSelect={act(() => setPaused(ids, true))}>
                暫停{count}
                {keys(':pause')}
              </ContextMenuItem>
            ) : (
              <ContextMenuItem onSelect={act(() => setPaused(ids, false))}>
                恢復{count}
                {keys(':resume')}
              </ContextMenuItem>
            )}
            <ContextMenuCheckboxItem
              checked={live.every((r) => r.estimate)}
              onCheckedChange={act(() => toggleEstimate(ids))}
            >
              金額是預估
            </ContextMenuCheckboxItem>
          </>
        )}
        {one?.base && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={act(skipNext)}>
              略過下一期{keys(':skip')}
            </ContextMenuItem>
            {one.base.skips.length > 0 && (
              <ContextMenuItem onSelect={act(() => unskip(''))}>
                取消略過{keys(':unskip')}
              </ContextMenuItem>
            )}
            <ContextMenuItem onSelect={act(openAccount)}>
              打開帳戶{keys('gx')}
            </ContextMenuItem>
          </>
        )}
        {editableLines.length > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant={
                editableLines.every((r) => r.deleted)
                  ? 'default'
                  : 'destructive'
              }
              onSelect={act(() => deleteLines(ids))}
            >
              {editableLines.every((r) => r.deleted) ? '取消刪除' : '刪除'}
              {count}
              {keys('dd', 'Delete')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    )
  }

  const feed = useKeyFeed(keymap, 'schedules', (k) => {
    if (mode === 'insert') return runInsert(k)
    if (mode === 'command') return runCommandKey(k)
    return runNormal(k)
  })

  // ---------- render

  const options = suggestions()
  const problem = current ? problems.get(current.id) : undefined
  const line =
    mode === 'command'
      ? null
      : (message ??
        (problem ? { text: problem.message, tone: 'error' as const } : null))
  /** Where a rule line's label and value sit, under the rule cell. */
  const ruleLabelLeft = layout.lefts.rule + 16
  const ruleValueLeft = ruleLabelLeft + RULE_LABEL
  const ruleValueWidth = Math.max(
    200,
    layout.widths.rule + layout.widths.next - 16 - RULE_LABEL,
  )

  /** A schedule's rule as lines under it (ADR-157): a field to a line, then its dates. */
  function ruleLinesView(row: ScheduleRow, index: number) {
    const form = formOf(row)
    const fields = formFields(form)
    const locked = editable(row, 'rule') !== null
    const rule = writeRRule(ruleOfForm(form))
    const dates = nextOccurrences(rule, today, form.shift, today, 3, off)
    const top = tops[index] ?? 0
    const lineClass =
      'absolute inset-x-0 border-b border-rule/40 bg-card/40 text-sm leading-normal'
    return (
      <div key={`rule-${row.id}`} data-row-id={row.id}>
        {fields.map((field, li) => {
          const on = ruleField === field && cursor.row === index
          const typing = on && ruleEdit
          const choices = typing ? suggestions() : []
          const numeric = fieldNumeric(field)
          return (
            <div
              key={field}
              data-rule-line
              data-rule-field={field}
              className={cn(
                lineClass,
                standard && !locked && 'cursor-text',
                locked && 'text-muted-foreground',
              )}
              style={{ top: top + (li + 1) * ROW_HEIGHT, height: ROW_HEIGHT }}
              onMouseDown={(e) => {
                e.preventDefault()
                // Right clicks are the context menu's.
                if (e.button !== 0) return
                pickRuleLine(index, field, {
                  enter: e.detail === 2,
                  extend: false,
                  toggle: false,
                  x: e.clientX,
                  y: e.clientY,
                })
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
                style={{ left: ruleLabelLeft - 8 }}
              />
              <span
                className="absolute inset-y-0 flex items-center truncate text-xs text-muted-foreground"
                style={{ left: ruleLabelLeft, width: RULE_LABEL }}
              >
                {fieldLabels[field]}
              </span>
              <span
                className={cn(
                  'absolute inset-y-0 flex items-center truncate px-2',
                  numeric && 'font-mono',
                )}
                style={{ left: ruleValueLeft, width: ruleValueWidth }}
              >
                {fieldText(form, field)}
              </span>
              {on && !typing && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute top-0 z-10 border-2 border-kraft/40 group-focus:border-kraft"
                  style={{
                    left: ruleValueLeft,
                    width: ruleValueWidth,
                    height: ROW_HEIGHT,
                  }}
                />
              )}
              {typing && (
                <div
                  data-cell-editor
                  className="absolute top-0 z-30"
                  style={{ left: ruleValueLeft, width: ruleValueWidth }}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <CellEditor
                    inputRef={inputRef}
                    value={edit}
                    label={fieldLabels[field]}
                    numeric={numeric === 'date' ? 'date' : undefined}
                    width={ruleValueWidth}
                    options={feed.waiting ? [] : choices}
                    pick={takenIndex(choices)}
                    caretPoint={caretPoint}
                    onChange={(value) => {
                      setEdit(value)
                      setPick(0)
                      setNavigated(false)
                    }}
                    calendar={
                      numeric === 'date'
                        ? {
                            value: parseDate(edit, now) ?? '',
                            onPick: (iso) => {
                              if (commitRule(iso)) setMode('normal')
                            },
                          }
                        : undefined
                    }
                    onKeyDown={(e) => {
                      if (!standard)
                        return feed.onInsertKeyDown(e, (n) =>
                          setEdit(eraseBeforeCaret(inputRef.current, edit, n)),
                        )
                      if (e.nativeEvent.isComposing) return
                      if (standardEditKey(e)) e.preventDefault()
                    }}
                    onChoose={(i) => {
                      // A clicked choice is taken, as Enter takes it.
                      if (commitRule(choices[i].value)) setMode('normal')
                    }}
                  />
                </div>
              )}
            </div>
          )
        })}
        <div
          className={cn(lineClass, 'text-xs text-muted-foreground')}
          style={{
            top: top + (fields.length + 1) * ROW_HEIGHT,
            height: ROW_HEIGHT,
          }}
        >
          <span
            className="absolute inset-y-0 flex items-center truncate"
            style={{ left: ruleLabelLeft, width: RULE_LABEL }}
          >
            接下來
          </span>
          <span
            className="absolute inset-y-0 flex items-center truncate px-2 font-mono"
            style={{ left: ruleValueLeft, width: ruleValueWidth * 2 }}
          >
            {dates.length === 0
              ? '今天之後沒有任何一期'
              : dates.map((d) => formatDate(d.date)).join('、')}
          </span>
        </div>
      </div>
    )
  }

  const tickedLines = linesOf(targetIds())

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          addLabel="新增排程"
          onAdd={() => {
            if (leaveCell()) openRow(0)
          }}
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="個"
          actions={[
            { label: '複製', run: () => copyLines(targetIds()) },
            tickedLines.some((r) => !r.paused)
              ? { label: '暫停', run: () => setPaused(targetIds(), true) }
              : { label: '恢復', run: () => setPaused(targetIds(), false) },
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
        aria-label="排程"
        aria-rowcount={rows.length}
        data-pane="schedules"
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
                        (c === 'outflow' || c === 'inflow') && 'justify-end',
                      )}
                    >
                      {scheduleLabels[c]}
                    </span>
                  ))}
                </div>

                {rows.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    還沒有排程。
                    {standard ? (
                      '按「新增排程」'
                    ) : (
                      <>
                        按{' '}
                        <kbd className="font-mono text-foreground">o</kbd>{' '}
                      </>
                    )}
                    新增一個，例如每月 5 日的房租、每年 3/15 的保費。
                  </p>
                )}

                <div style={{ height: bodyHeight }} className="relative">
                  {selection && (
                    <div
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 border-l-2 border-kraft bg-kraft/15"
                      style={{
                        top: tops[selection.from] ?? 0,
                        height:
                          (tops[selection.to] ?? 0) +
                          heightOf(rows[selection.to]) * ROW_HEIGHT -
                          (tops[selection.from] ?? 0),
                      }}
                    />
                  )}
                  {current && !ruleField && (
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
                            left: layout.lefts[column],
                            width: layout.widths[column],
                            height: ROW_HEIGHT,
                          }}
                        />
                      )}
                    </>
                  )}

                  {rows.map((row, index) => (
                    <ScheduleLine
                      key={row.id}
                      budgetId={budgetId}
                      row={row}
                      index={index}
                      layout={layout}
                      status={statuses[index]}
                      problem={problems.get(row.id)}
                      ctx={ctx}
                      next={nextOf(row, today, off)}
                      top={tops[index] ?? 0}
                      ruleOpen={ruleOpen.has(row.id)}
                      onToggleRule={() => {
                        if (!leaveCell()) return
                        toggleRule(index)
                      }}
                      ticked={standard ? ticked.has(row.id) : null}
                      onTick={(shift) => {
                        if (!leaveCell()) return
                        if (shift) tickRange(tickFrom.current, index)
                        else toggleTick(index)
                      }}
                      onPick={(col, click) => pickCell(index, col, click)}
                    />
                  ))}

                  {rows.map(
                    (row, index) =>
                      ruleOpen.has(row.id) && ruleLinesView(row, index),
                  )}

                  {mode === 'insert' && !ruleEdit && current && (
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
                          bulk && selection
                            ? `${scheduleLabels[column]}（選取的排程）`
                            : scheduleLabels[column]
                        }
                        numeric={
                          column === 'next'
                            ? 'date'
                            : column === 'outflow' || column === 'inflow'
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
                          column === 'next' && !bulk
                            ? {
                                value:
                                  parseDate(
                                    edit,
                                    now,
                                    nextOf(current, today, off)?.nominal,
                                  ) ?? '',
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
        extra={scheduleStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={scheduleKeys}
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
          <span className="truncate text-muted-foreground">
            {selection
              ? `已選 ${selection.to - selection.from + 1} 個 · d 刪除 · y 複製 · c 修改 · :pause 暫停 · ? 快捷鍵`
              : ruleField
                ? standard
                  ? '週期的設定：點值修改（選項從清單選）· ↑↓ 換行 · 點週期收合 · 改完自動儲存'
                  : '週期的設定：j k 換行 · i 修改（選項從清單選）· Tab 到下一行 · za 收合'
                : currentManaged
                  ? `${managedLabels[currentManaged.kind]}（唯讀）· ${standard ? '右鍵「打開帳戶」' : 'gx 打開'}${currentManaged.kind === 'loan' ? '那筆貸款' : currentManaged.kind === 'installment' ? '帳戶，展開那筆刷卡交易' : '那張卡'}去改設定 · :skip 略過下一期`
                  : standard
                    ? '點格子編輯 · Enter 下一列 · Tab 下一格 · Esc 取消 · 右鍵更多動作 · : 指令 · 改完自動儲存'
                    : 'hjkl 移動 · i 編輯 · o 新增 · gx 打開帳戶 · :skip 略過下一期 · :w 儲存 · ? 快捷鍵'}
          </span>
        )}
      </div>
    </div>
  )
}

function ScheduleLine({
  budgetId,
  row,
  index,
  layout,
  status,
  problem,
  ctx,
  next,
  top,
  ruleOpen,
  onToggleRule,
  ticked,
  onTick,
  onPick,
}: {
  budgetId: string
  row: ScheduleRow
  index: number
  layout: Layout
  status: ScheduleStatus
  problem: ScheduleProblem | undefined
  ctx: Context
  next: ReturnType<typeof nextOf>
  /** Where the line is: rule lines of the schedules above push it down. */
  top: number
  /** Whether its rule's lines are open under it (ADR-157). */
  ruleOpen: boolean
  onToggleRule: () => void
  /** Standard mode's tick box: whether it is ticked; null in Vim mode. */
  ticked: boolean | null
  onTick: (shift: boolean) => void
  onPick: (col: number, click: Click) => void
}) {
  const marker = problem
    ? '!'
    : { clean: '', new: '+', changed: '~', deleted: '-' }[status]
  const transfer = row.transferTo ? ctx.accounts.get(row.transferTo) : undefined
  const needsCategory =
    lineCategoryMode(row.accountId, row.transferTo, ctx) === 'required'
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  const managed = managedOf(row)

  function content(c: ScheduleColumn, col: number): React.ReactNode {
    const bad = problem?.field === c && 'text-destructive'
    switch (c) {
      case 'rule': {
        const Chevron = ruleOpen ? ChevronDownIcon : ChevronRightIcon
        return (
          <span key={c} data-col={col} className={cn(cell, 'gap-1', bad)}>
            {/* The mouse's za: the rule's lines under the line (ADR-157). */}
            <button
              type="button"
              tabIndex={-1}
              aria-label={ruleOpen ? '收合週期的設定' : '展開週期的設定'}
              title={ruleOpen ? '收合（za）' : '展開週期的設定（za）'}
              className="-ml-1 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
              onMouseDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (e.button === 0) onToggleRule()
              }}
            >
              <Chevron className="size-3.5" />
            </button>
            <span className="truncate">
              {ruleText(row) || (
                <span className="text-muted-foreground/60">每月…</span>
              )}
            </span>
          </span>
        )
      }
      case 'next':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'font-mono', bad)}
            title={
              next && next.date !== next.nominal
                ? `${formatDate(next.nominal)} 遇假日，${formatDate(next.date)} 入帳`
                : undefined
            }
          >
            {row.paused ? (
              <span className="flex items-center gap-1 font-sans text-muted-foreground">
                <PauseIcon className="size-3.5" />
                暫停
              </span>
            ) : next ? (
              <span className="flex items-center gap-1">
                {formatDate(next.date)}
                {next.date !== next.nominal && (
                  <RedoIcon className="size-3 text-muted-foreground" />
                )}
              </span>
            ) : row.rule ? (
              <span className="font-sans text-muted-foreground">已結束</span>
            ) : null}
          </span>
        )
      case 'payee':
        return (
          <span key={c} data-col={col} className={cn(cell, bad)}>
            {transfer && managed ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <ArrowRightLeftIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <Link
                  to="/b/$budgetId/accounts/$accountId"
                  params={{ budgetId, accountId: managed.accountId }}
                  className="truncate underline-offset-4 hover:underline"
                  title={managedReason(managed)}
                >
                  {transfer.name}
                </Link>
              </span>
            ) : transfer ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <ArrowRightLeftIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{transfer.name}</span>
              </span>
            ) : (
              <span className="truncate">{row.payee}</span>
            )}
          </span>
        )
      case 'note':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'text-muted-foreground')}
          >
            <span className="truncate">{row.note}</span>
          </span>
        )
      case 'category':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(
              cell,
              (!needsCategory || managed) && 'text-muted-foreground',
              bad,
            )}
          >
            <span className="truncate">
              {managed && managed.kind !== 'installment'
                ? managed.kind === 'loan'
                  ? '本金、利息'
                  : '—'
                : row.categoryId
                  ? ctx.categories.get(row.categoryId)?.path
                  : needsCategory
                    ? ''
                    : '—'}
            </span>
          </span>
        )
      case 'account':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'text-muted-foreground', bad)}
          >
            <span className="truncate">
              {ctx.accounts.get(row.accountId)?.name ?? ''}
            </span>
          </span>
        )
      case 'outflow':
      case 'inflow':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'amount justify-end', bad)}
            title={row.estimate ? '預估金額：入帳後要確認' : undefined}
          >
            {managed && managed.kind !== 'installment'
              ? c === 'outflow' && (
                  <span className="font-sans text-xs text-muted-foreground">
                    {managedAmountText[managed.kind]}
                  </span>
                )
              : scheduleAmountText(row, c, ctx.minorUnits)}
          </span>
        )
      case 'estimate':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'justify-center')}
            title={row.estimate ? '預估金額：入帳後要確認' : undefined}
          >
            {row.estimate && (
              <CheckIcon className="size-3.5 text-kraft" aria-label="預估" />
            )}
          </span>
        )
      case 'mode':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(
              cell,
              'text-xs',
              row.budgetMode === 'notBudgeted' || !needsCategory
                ? 'text-muted-foreground'
                : 'text-kraft',
            )}
          >
            {needsCategory ? modeLabels[row.budgetMode] : '—'}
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
        'absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
        row.deleted && 'text-muted-foreground line-through',
        row.paused && !row.deleted && 'text-muted-foreground',
        ticked && 'bg-kraft/15',
        ticked !== null && !managed && 'cursor-text',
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
          ticked !== null && 'cursor-pointer',
          problem || status === 'deleted' ? 'text-destructive' : 'text-kraft',
        )}
        title={
          problem?.message ??
          (managed
            ? `${managedLabels[managed.kind]}：${managedReason(managed)}`
            : undefined)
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
        {managed && !marker ? (
          <LockIcon
            className="size-3 text-muted-foreground"
            aria-label={managedLabels[managed.kind]}
          />
        ) : (
          marker
        )}
      </span>
      {scheduleColumns.map((c, col) => content(c, col))}
    </div>
  )
}
