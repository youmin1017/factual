import {
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  LockIcon,
  XIcon,
} from 'lucide-react'
import { Fragment, useEffect, useRef, useState } from 'react'
import { Amount } from '#/components/amount'
import { CommandLine } from '#/components/command-line'
import {
  CellEditor,
  eraseBeforeCaret,
  nextPick,
} from '#/components/register/cell-editor'
import {
  KeyHelp,
  budgetKeys,
  budgetStandard,
} from '#/components/register/key-help'
import { useKeyFeed } from '#/components/register/use-key-feed'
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
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '#/components/ui/dropdown-menu'
import {
  LABEL_LINE,
  afterSubtree,
  available,
  categoryNodes,
  copyLastMonth,
  fillPlan,
  findEnvelope,
  guidesBelow,
  monthLabel,
  newPlace,
  offTarget,
  pastePlan,
  pasteTargets,
  siblingsOf,
  topDown,
  treeGuides,
} from '#/lib/budget-month'
import {
  baseText,
  categorySettings,
  hasSettings,
  parseBase,
  settingLines,
  settingOn,
  settingPlace,
} from '#/lib/category-lines'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import {
  inheritedLabels,
  labelOptions,
  labelsText,
  sameLabels,
  takeLabel,
  usedLabels,
} from '#/lib/labels'
import { amountInputValue, formatAmount } from '#/lib/money'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import { activityQuery } from '#/lib/query'
import { evalAmount, parseTsv, toTsv } from '#/lib/register'
import { plainWords } from '#/lib/standard'
import { cn } from '#/lib/utils'
import {
  deleteNodes,
  pasteCopy,
  pasteCut,
  restoreNodes,
  unpaste,
} from './category-tree'
import { EnvelopeBalance } from './envelope-state'
import type { Category } from '#/lib/budget'
import type { LineStatus } from '#/lib/budget-buffer'
import type {
  BudgetLine,
  CategoryNode,
  MonthLines,
  NewPlace,
  TreeGuide,
} from '#/lib/budget-month'
import type { CategorySetting, CategorySettingKey } from '#/lib/category-lines'
import type { Key, Keymap } from '#/lib/keymap'
import type { CategoryApi } from './category-api'
import type { Pasted } from './category-tree'

const ROW_HEIGHT = 32
/**
 * The name column, then allocation, spending and balance for each month;
 * standard mode puts a tick box first (ADR-155).
 */
/**
 * The gutter (the line's mark: + new, ~ changed, as in the other grids;
 * standard mode's tick box beside it), the name column, then allocation,
 * spending and balance for each month.
 */
function template(months: number, tick = false): string {
  return `${tick ? '3.25rem' : '1.75rem'} minmax(8rem, 1fr) repeat(${months * 3}, minmax(4.5rem, 7rem))`
}

/** Where a click was, and with which keys held. */
interface Click {
  /** On the name or an allocation cell, not elsewhere in the line. */
  cell: boolean
  /** Asks to edit at once (Vim mode: a double click, or an allocation). */
  enter: boolean
  /** Shift held. */
  extend: boolean
  /** Ctrl or ⌘ held. */
  toggle: boolean
  x: number
  y: number
}

export interface Allocation {
  categoryId: string
  amount: number
}

/**
 * One undoable change, done again or taken back by saving. `month` marks an
 * allocation, so undoing it from another month says which.
 */
interface Step {
  month?: string
  label?: string
  undo: () => Promise<string | null>
  redo: () => Promise<string | null>
}

interface Message {
  text: string
  tone: 'info' | 'error'
}

/** `visual` is Vim's linewise visual mode (`V`), as in the register. */
type Mode = 'normal' | 'visual' | 'insert' | 'command'
/** -1 for the name column, else the month (0, 1, 2) whose allocation it is. */
type Column = number
const NAME = -1
/**
 * What insert mode is typing: an allocation, a new name, a new category,
 * or one of a category's settings under its line (ADR-165): its labels
 * (the picker) or its base amount.
 */
type Target = 'allocate' | 'rename' | 'new' | 'labels' | 'base'

/**
 * What `y` and `d` keep for `p`. `y` keeps both the envelopes' allocations
 * (in line order, for `p` on an allocation column) and the categories with
 * what is under them and their allocations (for `p` on the name column).
 * `d` keeps what it took from its column: cleared allocations, or deleted
 * categories (`cut`: pasting moves them back in).
 */
interface Yank {
  amounts: Array<number>
  nodes: Array<CategoryNode>
  /** Allocations of the yanked categories, by the id they were yanked from. */
  allocations: Map<string, number>
  cut: boolean
}

/** A category being added: where it goes, and the line it is placed by. */
interface Draft {
  place: NewPlace
  anchorId: string
  /** Before the anchor, right after it, or after everything under it. */
  where: 'before' | 'next' | 'after'
}

interface Move {
  id: string
  to: { parentId: string | null; index: number }
  from: { parentId: string | null; index: number }
}

export type LineAction =
  | 'below'
  | 'above'
  | 'child'
  | 'rename'
  | 'down'
  | 'up'
  | 'indent'
  | 'outdent'
  | 'share'
  | 'archive'
  | 'delete'
  | 'base'
  | 'labels'

/**
 * The budget page's grid (M6, ADR-078..081): one line per category, expense
 * then income, with one to three months side by side, moved through and
 * selected as the register is (j/k, counts, gg/G, V; h/l across columns).
 * Each month's allocation column takes its budget; the name column renames
 * and edits the tree. `y` keeps lines (categories and allocations), `d` and
 * `p` act on the cursor's column. Every change waits in the page's buffer
 * until :w saves them all (ADR-109); `u` and Ctrl-r undo and redo in it.
 */

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(budgetKeys)

export function BudgetGrid({
  months,
  categories,
  minorUnits,
  keymap,
  canManage,
  onToggleArchived,
  onMonth,
  onMonthCount,
  allocate,
  lastMonth,
  categoryApi,
  scheduleNames,
  goals,
  pool,
  setBase,
  dirty,
  statuses,
  restored,
  onSave,
  onDiscard,
  edited,
  onOpenActivity,
}: {
  /** The months shown, each with the same lines (`pageMonths`). */
  months: Array<MonthLines>
  categories: Array<Category>
  minorUnits: number
  keymap: Keymap
  /** Whether the caller may change categories (the budget's owner). */
  canManage: boolean
  onToggleArchived: () => void
  /** Moves the months shown, `delta` months away. */
  onMonth: (delta: number) => void
  /** `:months N`: how many months to show; a message when fewer fit. */
  onMonthCount: (count: number) => string | null
  /** Saves allocations of a month; resolves to an error message, or null. */
  allocate: (month: string, set: Array<Allocation>) => Promise<string | null>
  /** The lines of the month before `month`, for `:copylast`. */
  lastMonth: (month: string) => Promise<Array<BudgetLine>>
  categoryApi: CategoryApi
  /** How a schedule is named in a target's parts: `健身房（每月 5 日）`. */
  scheduleNames: Map<string, string>
  /** The budget's goals by id: their name and place in the priority. */
  goals: Map<string, { name: string; order: number }>
  /** Money not given to any envelope (ADR-025); `:fill` stops at it. */
  pool: number
  /** Sets an envelope's base amount (0 removes it); an error message, or null. */
  setBase: (categoryId: string, amount: number) => Promise<string | null>
  /** How many changes wait for :w (ADR-109). */
  dirty: number
  /** The categories with changes waiting for :w, marked in the gutter. */
  statuses: Map<string, LineStatus>
  /** Whether the changes waiting are a draft left by an earlier visit. */
  restored: boolean
  /** Saves every change (:w). */
  onSave: () => Promise<{ ok: boolean; message: string }>
  /** Drops every change not saved (:e!). */
  onDiscard: () => void
  /** Changes whenever the buffer does (standard mode saves each change). */
  edited: unknown
  /** Opens the transactions of a query (`gx`: a line's 活動, ADR-194). */
  onOpenActivity?: (query: string) => void
}) {
  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLElement>(null)
  // The cursor follows a category, so it stays put across months.
  const [cursorId, setCursorId] = useState<string | null>(
    () => months[0]?.lines.find((l) => l.kind === 'envelope')?.id ?? null,
  )
  const [col, setCol] = useState<Column>(0)
  // The month the cursor is in (the first one on the name column): its lines
  // carry that month's numbers, and allocations go to it.
  const at = Math.min(Math.max(col, 0), months.length - 1)
  const { month, lines } = months[at]
  // Tree lines from a shared budget to its subcategories (ADR-197).
  const guides = treeGuides(lines)
  const onName = col === NAME
  /** The column `step` columns away: the name, then each month. */
  const stepCol = (step: 1 | -1): Column =>
    onName
      ? step > 0
        ? 0
        : NAME
      : Math.max(NAME, Math.min(at + step, months.length - 1))
  /**
   * Standard mode (ADR-155): a click edits, lines are ticked, a context
   * menu acts on them, and each change is saved as it is made.
   */
  const standard = useStandardMode()
  const columns = template(months.length, standard)
  /** How messages name the cursor's month. */
  const monthName = months.length > 1 ? monthLabel(month) : '本月'
  /** Room the sticky column heads take, so a line scrolled to stays visible. */
  const headHeight = ROW_HEIGHT * (months.length > 1 ? 2 : 1)
  const [mode, setMode] = useState<Mode>('normal')
  const [target, setTarget] = useState<Target>('allocate')
  /** Where visual mode started (a line id); the selection runs to the cursor. */
  const [anchorId, setAnchorId] = useState<string | null>(null)
  /** Whether the allocation typed goes into every selected envelope. */
  const [bulk, setBulk] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [edit, setEdit] = useState('')
  /** Categories whose settings are open under their line (ADR-165). */
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  /**
   * The setting the cursor is on, under the line `id`; the cursor is on a
   * line itself when null or when the cursor has left that line.
   */
  const [sub, setSub] = useState<{
    id: string
    key: CategorySettingKey
  } | null>(null)
  /** The labels picked so far, while the labels are edited (ADR-164). */
  const [labelPick, setLabelPick] = useState<Array<string> | null>(null)
  /** The highlighted label option, and whether ↑↓ chose it. */
  const [labelAt, setLabelAt] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(() =>
    restored && dirty > 0
      ? {
          text: standard
            ? '已還原上次未儲存的變更，並自動儲存'
            : '已還原上次未儲存的變更（:w 儲存，:e! 放棄）',
          tone: 'info',
        }
      : null,
  )
  const [help, setHelp] = useState(false)
  const [saving, setSaving] = useState(false)
  /** The ticked lines, by id (standard mode). */
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  /** The line a Shift-click ticks from. */
  const tickFrom = useRef(0)
  /** Where a click opened the cell editor, for its caret. */
  const [caretPoint, setCaretPoint] = useState<{
    x: number
    y: number
  } | null>(null)
  /** Standard mode: when the changes were last saved by themselves. */
  const [savedAt, setSavedAt] = useState<number | null>(null)
  /** The buffer the last automatic save tried, not tried again unchanged. */
  const tried = useRef<unknown>(null)
  /** The text the last copy put on the clipboard, to paste the amounts themselves. */
  const copiedText = useRef('')
  const pending = useRef({ count: '', op: '' })
  const history = useRef<{ undo: Array<Step>; redo: Array<Step> }>({
    undo: [],
    redo: [],
  })
  const yank = useRef<Yank | null>(null)
  const lastVisual = useRef<{ anchorId: string; cursorId: string } | null>(null)
  /** The lines a command typed from visual mode acts on (`:'<,'>`). */
  const commandLines = useRef<Array<BudgetLine> | null>(null)
  // Undo runs later; it needs the categories as they are then.
  const latest = useRef(categories)
  useEffect(() => {
    latest.current = categories
  }, [categories])

  const found = lines.findIndex((l) => l.id === cursorId)
  const row = found < 0 ? 0 : found
  const current = lines.at(row)
  /** The setting the cursor is on (ADR-165), or null on the line itself. */
  const setting =
    current && sub?.id === current.id && expanded.has(current.id)
      ? (categorySettings(current).find((s) => s.key === sub.key) ?? null)
      : null

  const anchorFound = lines.findIndex((l) => l.id === anchorId)
  const anchor = anchorFound < 0 ? row : anchorFound
  const range =
    mode === 'visual' || (mode === 'insert' && bulk)
      ? { from: Math.min(anchor, row), to: Math.max(anchor, row) }
      : null

  const anchorAt = draft ? lines.findIndex((l) => l.id === draft.anchorId) : -1
  const draftAt = !draft
    ? -1
    : anchorAt < 0
      ? lines.length
      : draft.where === 'before'
        ? anchorAt
        : draft.where === 'next'
          ? anchorAt + 1
          : afterSubtree(lines, anchorAt)

  useEffect(() => {
    setEditorStatus({ mode, dirty, standard })
  }, [mode, dirty, standard])
  useEffect(() => () => setEditorStatus(null), [])
  useEffect(() => {
    if ((mode === 'normal' || mode === 'visual') && !help)
      gridRef.current?.focus({ preventScroll: true })
  }, [mode, help])
  /** Where the cursor's setting sits under its line: line and cell. */
  const settingAt =
    setting && current ? settingPlace(settingLines(current), setting.key) : null
  const subLine = settingAt?.line
  useEffect(() => {
    const el = scrollRef.current?.querySelector(
      subLine === undefined
        ? `[data-line="${row}"]`
        : `[data-setting="${row}:${subLine}"]`,
    )
    el?.scrollIntoView({ block: 'nearest' })
  }, [row, subLine])

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plainWords(text) : text, tone })
  }

  function moveTo(index: number) {
    const to = lines.at(Math.max(0, Math.min(index, lines.length - 1)))
    if (to) setCursorId(to.id)
    setSub(null)
  }

  // ---------- settings under a line (ADR-165)

  /** The lines of settings shown under a line: its own while open. */
  function shownSettings(line: BudgetLine | undefined) {
    return line && expanded.has(line.id) ? settingLines(line) : []
  }

  /** Puts the cursor on cell `cell` of settings line `where` under `to` (or on `to`). */
  function landOn(
    to: BudgetLine | undefined,
    where: number | null,
    cell: number,
  ) {
    if (!to) return
    setCursorId(to.id)
    const cells = where === null ? undefined : shownSettings(to).at(where)
    const s = cells?.at(Math.min(cell, cells.length - 1))
    setSub(s ? { id: to.id, key: s.key } : null)
  }

  /** Down `n` lines, through the settings of open lines. */
  function down(n: number) {
    let r = row
    let where = settingAt ? settingAt.line : null
    for (let i = 0; i < n; i++) {
      const list = shownSettings(lines[r])
      if (where === null) {
        if (list.length > 0) where = 0
        else if (r < lines.length - 1) r++
      } else if (where < list.length - 1) where++
      else if (r < lines.length - 1) {
        r++
        where = null
      }
    }
    landOn(lines.at(r), where, settingAt?.cell ?? 0)
  }

  /** Up `n` lines, through the settings of open lines. */
  function up(n: number) {
    let r = row
    let where = settingAt ? settingAt.line : null
    for (let i = 0; i < n; i++) {
      if (where === null) {
        if (r === 0) break
        r--
        const list = shownSettings(lines[r])
        where = list.length > 0 ? list.length - 1 : null
      } else if (where > 0) where--
      else where = null
    }
    landOn(lines.at(r), where, settingAt?.cell ?? 0)
  }

  /** `h` / `l` on a line of settings: to the other setting on it. */
  function side(step: 1 | -1) {
    if (!settingAt || !current) return
    landOn(current, settingAt.line, Math.max(0, settingAt.cell + step))
  }

  /**
   * `za` (and the arrow by the name): shows or hides a category's settings
   * under its line; `zo` shows them with the cursor on the first, `zc`
   * hides them.
   */
  function toggleDetails(id: string, enter: boolean, open?: boolean) {
    const line = lines.find((l) => l.id === id)
    if (!line || !hasSettings(line))
      return say('這一行沒有可以展開的設定', 'error')
    const next = new Set(expanded)
    const show = open ?? !next.has(id)
    if (show) next.add(id)
    else next.delete(id)
    setExpanded(next)
    if (enter && show) {
      setCursorId(id)
      setSub({ id, key: settingLines(line)[0][0].key })
    } else if (!show && sub?.id === id) {
      setCursorId(id)
      setSub(null)
    }
    if (show)
      say(
        standard
          ? '設定在這一行底下：點一下修改，改完自動儲存'
          : '設定在這一行底下：j k 移動、i 修改，zc 收起；:w 和其他變更一起儲存',
      )
  }

  /** Opens line `index`'s settings and edits `key` (the menus). */
  function openSetting(index: number, key: CategorySettingKey) {
    const line = lines.at(index)
    if (!line) return
    const place = categorySettings(line).findIndex((s) => s.key === key)
    if (place < 0)
      return say(
        key === 'base'
          ? (notEditable(line) ?? '只有預算有基本額')
          : '這一行沒有這個設定',
        'error',
      )
    setExpanded((prev) => new Set(prev).add(line.id))
    setCursorId(line.id)
    setSub({ id: line.id, key })
    editSetting(line, categorySettings(line)[place])
  }

  /**
   * Edits a setting of `line`: labels in the picker, the base typed, a
   * yes or no switched. `clear` starts empty, or with what was typed.
   */
  function editSetting(
    line: BudgetLine,
    s: CategorySetting,
    clear: boolean | string = false,
  ) {
    switch (s.key) {
      case 'labels':
        return startLabels(lines.indexOf(line), clear)
      case 'pooled':
        return toggleShare([line])
      case 'archived':
        return toggleArchive([line])
      case 'base': {
        const amount = line.category?.budgetBase ?? 0
        setCursorId(line.id)
        setCaretPoint(null)
        setEdit(
          typeof clear === 'string'
            ? clear
            : clear || amount === 0
              ? ''
              : amountInputValue(amount, minorUnits),
        )
        setTarget('base')
        setBulk(false)
        setMessage(null)
        setMode('insert')
      }
    }
  }

  /** Takes the base typed; false, with a message, when it is not an amount. */
  function commitBase(): boolean {
    if (!current) return true
    const to = parseBase(edit, minorUnits)
    if (typeof to === 'string') {
      say(to, 'error')
      return false
    }
    setEdit('')
    changeBase(current, to)
    return true
  }

  /** What a setting's line shows in the status line. */
  function settingHint(s: CategorySetting): string {
    if (standard) return `${s.label}：點一下${s.toggle ? '切換' : '修改'}`
    return `${s.label}：${s.toggle ? 'i 切換' : 'i 修改、c 清空再輸入'} · j k 移動 · zc 收起`
  }

  /** The envelope `step` lines away that takes an allocation, if any. */
  function nextEnvelope(from: number, step: 1 | -1): number | null {
    for (let i = from + step; i >= 0 && i < lines.length; i += step) {
      if (lines[i].kind === 'envelope') return i
    }
    return null
  }

  /** Why a line takes no allocation, or null when it does. */
  function notEditable(line: BudgetLine): string | null {
    switch (line.kind) {
      case 'section':
        return line.section === 'expense'
          ? '這一行是支出的合計：到底下的預算分配'
          : '收入進入資金池，不用分配預算'
      case 'income':
        return '收入進入資金池，不用分配預算'
      case 'group':
        return `「${line.name}」的子類別各自有預算：到子類別分配`
      case 'member': {
        const parent = line.path.split('/').slice(0, -1).join('/')
        return `「${line.name}」和上層共用預算：到「${parent}」分配`
      }
      case 'label':
        return '標籤的合計是算出來的：到有這個標籤的類別分配'
      default:
        return null
    }
  }

  // ---------- saving and undo

  /**
   * `:w`: every change in one request (ADR-109). Standard mode saves by
   * itself (`auto`) and says so only when it fails.
   */
  async function save(auto = false) {
    setSaving(true)
    const result = await onSave()
    setSaving(false)
    if (auto && result.ok) return setSavedAt(Date.now())
    say(result.message, result.ok ? 'info' : 'error')
  }

  // Standard mode saves each change once no cell is being typed in; a
  // buffer that failed is not tried again until it changes.
  useEffect(() => {
    if (!standard || dirty === 0 || saving) return
    if (mode === 'insert' || mode === 'command') return
    if (tried.current === edited) return
    tried.current = edited
    void save(true)
  })

  async function run(fn: () => Promise<string | null>): Promise<boolean> {
    setSaving(true)
    const error = await fn()
    setSaving(false)
    if (error) {
      say(error, 'error')
      return false
    }
    return true
  }

  function remember(step: Step) {
    history.current.undo.push(step)
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
  }

  /** Does `step`, and remembers it when it worked. */
  async function record(step: Step, done?: string): Promise<boolean> {
    if (!(await run(step.redo))) return false
    remember(step)
    if (done) say(done)
    return true
  }

  function stepName(step: Step): string {
    if (step.month && (step.month !== month || months.length > 1))
      return ` ${monthLabel(step.month)}的分配`
    return step.label ? `：${step.label}` : ''
  }

  async function undo() {
    const step = history.current.undo.pop()
    if (!step) return say('已經是最早的狀態')
    if (!(await run(step.undo))) {
      history.current.undo.push(step)
      return
    }
    history.current.redo.push(step)
    say(`已復原${stepName(step)}`)
  }

  async function redo() {
    const step = history.current.redo.pop()
    if (!step) return say('已經是最新的狀態')
    if (!(await run(step.redo))) {
      history.current.redo.push(step)
      return
    }
    history.current.undo.push(step)
    say(`已重做${stepName(step)}`)
  }

  // ---------- allocations

  function allocationStep(
    m: string,
    changes: Array<{ categoryId: string; from: number; to: number }>,
  ): Step {
    const set = (pick: 'from' | 'to') => () =>
      allocate(
        m,
        changes.map((c) => ({ categoryId: c.categoryId, amount: c[pick] })),
      )
    return { month: m, undo: set('from'), redo: set('to') }
  }

  /** Sets envelopes to amounts, as one undo step. */
  function setAllocations(
    set: Array<{ line: BudgetLine; amount: number }>,
    done: string,
  ) {
    const changes = set
      .filter((s) => s.amount !== s.line.allocated)
      .map((s) => ({
        categoryId: s.line.id,
        from: s.line.allocated,
        to: s.amount,
      }))
    if (changes.length === 0) return say('分配沒有改變')
    void record(allocationStep(month, changes), done)
  }

  function setAllocation(line: BudgetLine, amount: number) {
    if (amount === line.allocated) return
    setAllocations(
      [{ line, amount }],
      `「${line.path}」${monthName}分配 ${formatAmount(amount, minorUnits)}`,
    )
  }

  async function copyLast() {
    let last: Array<BudgetLine>
    try {
      last = await lastMonth(month)
    } catch {
      return say('讀不到上個月的預算', 'error')
    }
    const set = copyLastMonth(lines, last)
    if (set.length === 0)
      return say('沒有要複製的：本月還沒分配的預算，上個月也沒分配')
    await record(
      allocationStep(
        month,
        set.map((s) => ({ categoryId: s.categoryId, from: 0, to: s.amount })),
      ),
      `照上個月分配了 ${set.length} 個預算（u 可以復原）`,
    )
  }

  function envelopesOf(sel: Array<BudgetLine>): Array<BudgetLine> {
    return sel.filter((l) => l.kind === 'envelope')
  }

  /**
   * `y`: the lines, categories and allocations both (of the cursor's month),
   * so `p` on the name column brings the budget along with the categories.
   */
  function yankLines(sel: Array<BudgetLine>) {
    const env = envelopesOf(sel)
    const nodes = nodesOf(sel)
    if (env.length === 0 && nodes.length === 0)
      return say('選取的範圍裡沒有類別')
    const byId = new Map(lines.map((l) => [l.id, l]))
    const allocations = new Map<string, number>()
    for (const n of topDown(nodes)) {
      const l = byId.get(n.sourceId)
      if (l?.kind === 'envelope' && l.allocated !== 0)
        allocations.set(n.sourceId, l.allocated)
    }
    yank.current = {
      amounts: env.map((l) => l.allocated),
      nodes,
      allocations,
      cut: false,
    }
    say(
      onName
        ? `已複製 ${nodes.length} 個類別和它們的分配（p 貼上新類別）`
        : `已複製 ${env.length} 個預算的分配（p 從游標往下貼上）`,
    )
  }

  /** `d` on an allocation column: cleared, and kept for `p`. */
  function cutAmounts(sel: Array<BudgetLine>) {
    const env = envelopesOf(sel)
    if (env.length === 0) return say('選取的範圍裡沒有預算')
    yank.current = {
      amounts: env.map((l) => l.allocated),
      nodes: [],
      allocations: new Map(),
      cut: false,
    }
    setAllocations(
      env.map((line) => ({ line, amount: 0 })),
      `已清除 ${env.length} 個預算的分配（p 可以貼上）`,
    )
  }

  function pasteAmounts(amounts: Array<number>, from: number) {
    const targets = pasteTargets(lines, from, amounts.length)
    if (targets.length === 0) return say('游標下面沒有預算可以貼上')
    setAllocations(
      targets.map((line, i) => ({ line, amount: amounts[i] })),
      targets.length < amounts.length
        ? `已貼上 ${targets.length} 個預算的分配（下面只剩 ${targets.length} 個預算）`
        : `已貼上 ${targets.length} 個預算的分配`,
    )
  }

  // ---------- targets (ADR-086)

  /**
   * `:fill`: the envelopes of `sel` with a target get it, as one undo step:
   * bases and schedules first, then goals by priority, as far as the pool
   * goes (ADR-093); `:fill!` (`force`) fills them all.
   */
  function fill(sel: Array<BudgetLine>, selected: boolean, force: boolean) {
    const goalOrder = new Map([...goals].map(([id, g]) => [id, g.order]))
    const { set, short } = fillPlan(sel, { pool, goalOrder, force })
    const money = (n: number) => formatAmount(n, minorUnits)
    const missing = short
      .map(
        (x) =>
          `${x.goalId ? (goals.get(x.goalId)?.name ?? '儲蓄目標') : `「${x.line.path}」`} ${money(x.missing)}`,
      )
      .join('、')
    const lacking = short.length
      ? `資金池不夠，還差：${missing}（:fill! 全部照目標）`
      : ''
    if (set.length === 0) {
      if (lacking) return say(`沒有分配任何預算：${lacking}`, 'error')
      return say(
        selected
          ? '選取的預算都已經照目標分配了（或沒有目標）'
          : `${monthName}有目標的預算都已經照目標分配了`,
      )
    }
    setAllocations(
      set,
      `${monthName}照目標分配了 ${set.length} 個預算${lacking ? `；${lacking}` : ''}（u 可以復原）`,
    )
  }

  // ---------- moving money between envelopes (ADR-095)

  /** Says when taking `amount` from `line` dips into what it holds for others. */
  function dipNote(line: BudgetLine, amount: number): string {
    const free = available(line)
    return amount > free
      ? `（動用了「${line.path}」為排程和目標保留的 ${formatAmount(amount - Math.max(free, 0), minorUnits)}）`
      : ''
  }

  /** `:move N 分類`: N of the cursor's month from the cursor's envelope to another. */
  function moveMoney(arg: string) {
    const line = current
    if (!line) return
    const why = notEditable(line)
    if (why) return say(why, 'error')
    const m = /^(\S+)\s+(.+)$/.exec(arg)
    if (!m)
      return say('用法：:move 500 飲食（從這個預算移 500 到「飲食」）', 'error')
    const amount = evalAmount(m[1], minorUnits)
    if (amount === null || amount <= 0)
      return say(`「${m[1]}」不是大於 0 的金額`, 'error')
    const to = findEnvelope(lines, m[2])
    if (typeof to === 'string') return say(to, 'error')
    if (to.id === line.id) return say('要移到另一個預算', 'error')
    setAllocations(
      [
        { line, amount: line.allocated - amount },
        { line: to, amount: to.allocated + amount },
      ],
      `${monthName}從「${line.path}」移 ${formatAmount(amount, minorUnits)} 到「${to.path}」${dipNote(line, amount)}（u 可以復原）`,
    )
  }

  /**
   * `:cover 分類`: the cursor's overspent envelope gets what it is short in
   * the cursor's month from another envelope; `:cover` alone takes it from
   * the pool.
   */
  function coverGap(arg: string) {
    const line = current
    if (!line) return
    const why = notEditable(line)
    if (why) return say(why, 'error')
    if (line.balance >= 0)
      return say(`「${line.path}」${monthName}沒有超支`, 'error')
    const gap = -line.balance
    const money = formatAmount(gap, minorUnits)
    if (!arg) {
      return setAllocations(
        [{ line, amount: line.allocated + gap }],
        `從資金池補了「${line.path}」超支的 ${money}${
          pool < gap ? '（資金池不夠，變成負的）' : ''
        }（u 可以復原）`,
      )
    }
    const from = findEnvelope(lines, arg)
    if (typeof from === 'string') return say(from, 'error')
    if (from.id === line.id) return say('要從另一個預算補', 'error')
    setAllocations(
      [
        { line: from, amount: from.allocated - gap },
        { line, amount: line.allocated + gap },
      ],
      `用「${from.path}」的 ${money} 補了「${line.path}」的超支${dipNote(from, gap)}（u 可以復原）`,
    )
  }

  /** `:base N`: the cursor's envelope's base amount; `:base` alone says it. */
  function base(arg: string) {
    const line = current
    if (!line) return
    if (line.kind !== 'envelope' || !line.category) {
      return say(notEditable(line) ?? '只有預算有基本額', 'error')
    }
    const from = line.category.budgetBase ?? 0
    if (!arg) {
      return say(
        from > 0
          ? `「${line.path}」的基本額是 ${formatAmount(from, minorUnits)}（:base 0 移除）`
          : `「${line.path}」還沒有基本額：:base 1000 設定每個月的基本額`,
      )
    }
    const to = evalAmount(arg, minorUnits)
    if (to === null) return say(`「${arg}」不是金額`, 'error')
    if (to < 0) return say('基本額不能是負的', 'error')
    changeBase(line, to)
  }

  /** Sets an envelope's base amount (0 removes it), as one undo step. */
  function changeBase(line: BudgetLine, to: number) {
    const from = line.category?.budgetBase ?? 0
    if (to === from) return say('基本額沒有改變')
    const id = line.id
    void record(
      {
        label: `「${line.path}」的基本額`,
        undo: () => setBase(id, from),
        redo: () => setBase(id, to),
      },
      to === 0
        ? `已移除「${line.path}」的基本額`
        : `「${line.path}」每個月的基本額是 ${formatAmount(to, minorUnits)}；:fill 照目標分配`,
    )
  }

  /** What a label's line counts, for the status line (ADR-164). */
  function labelText(label: string): string {
    const own = categories.filter((c) => c.labels.includes(label))
    const paths = own.map(
      (c) => lines.find((l) => l.id === c.id)?.path ?? c.name,
    )
    return `標籤「${label}」：${paths.join('、')}${
      own.some((c) => categories.some((x) => x.parentId === c.id))
        ? '（連同子類別）'
        : ''
    }；花費是這些類別的花費，分配和餘額只算各自有預算的`
  }

  /** What the cursor's envelope holds for others, for the status line. */
  function spokenText(line: BudgetLine): string | null {
    const x = line.spoken
    if (line.kind !== 'envelope' || !x) return null
    const money = (n: number) => formatAmount(n, minorUnits)
    const parts = [
      ...(x.schedules > 0 ? [`排程預留 ${money(x.schedules)}`] : []),
      ...(x.goals > 0 ? [`目標已存 ${money(x.goals)}`] : []),
    ]
    const free = available(line)
    return `可動用 ${money(free)}（餘額 ${money(line.balance)}：${parts.join('、')}）${
      free < 0 ? '，不夠付已保留的' : ''
    }`
  }

  /** The cursor's target and its parts, for the status line. */
  function targetText(line: BudgetLine): string | null {
    const goal = line.target
    if (line.kind !== 'envelope' || !goal) return null
    const money = (n: number) => formatAmount(n, minorUnits)
    const parts = [
      ...(goal.base ? [`基本 ${money(goal.base)}`] : []),
      ...goal.schedules.map(
        (s) =>
          `${scheduleNames.get(s.scheduleId) ?? '排程'} ${money(s.amount)}`,
      ),
      // Savings goals ask after the schedules (ADR-093).
      ...goal.goals.map(
        (g) => `${goals.get(g.goalId)?.name ?? '儲蓄目標'} ${money(g.amount)}`,
      ),
    ]
    const diff = goal.total - line.allocated
    const off =
      diff === 0
        ? '已照目標分配'
        : diff > 0
          ? `還差 ${money(diff)}，:fill 補上`
          : `多分配了 ${money(-diff)}`
    return `${monthName}目標 ${money(goal.total)} ＝ ${parts.join(' ＋ ')}（${off}）`
  }

  // ---------- the category tree (ADR-079, ADR-080)

  /** The category as it is now, for undo; an error when it is gone. */
  function fresh(id: string): Category | string {
    return latest.current.find((c) => c.id === id) ?? '找不到這個類別了'
  }

  /** Changes several categories, reloading once. */
  function updateAll(
    changes: Array<{
      id: string
      set: Partial<Pick<Category, 'name' | 'pooled' | 'archived' | 'labels'>>
    }>,
  ) {
    return async () => {
      let error: string | null = null
      for (const ch of changes) {
        const c = fresh(ch.id)
        const e =
          typeof c === 'string' ? c : await categoryApi.update(c, ch.set, true)
        error ??= e
      }
      await categoryApi.reload()
      return error
    }
  }

  /** Moves several categories, reloading once; back to front positions first. */
  function moveAll(moves: Array<Move>, way: 'to' | 'from') {
    return async () => {
      const order =
        way === 'to'
          ? moves
          : moves.toSorted((a, b) => a.from.index - b.from.index)
      let error: string | null = null
      for (const m of order) {
        const p = m[way]
        error ??= await categoryApi.move(m.id, p.parentId, p.index, true)
      }
      await categoryApi.reload()
      return error
    }
  }

  function mayManage(): boolean {
    if (!canManage) say('只有帳本的擁有者能修改類別', 'error')
    return canManage
  }

  /** The categories of `sel` that may be changed (no headings, no system ones). */
  function categoriesOf(sel: Array<BudgetLine>): Array<Category> {
    return sel
      .map((l) => l.category)
      .filter((c): c is Category => !!c && !c.isSystem)
  }

  /** The top-most categories of `sel`, each with what is under it. */
  function nodesOf(sel: Array<BudgetLine>): Array<CategoryNode> {
    return categoryNodes(
      categories,
      categoriesOf(sel).map((c) => c.id),
    )
  }

  function openDraft(
    how: 'below' | 'above' | 'child',
    line: BudgetLine | undefined = current,
  ) {
    if (!mayManage() || !line) return
    if (line.kind === 'label')
      return say('標籤是類別上的：在類別的標籤欄加上標籤，這裡就會出現')
    const place = newPlace(categories, line, how)
    if (!place) return say('類別最多三層')
    setDraft({
      place,
      anchorId: line.id,
      where: !line.category
        ? how === 'child'
          ? 'after'
          : 'next'
        : // System categories are listed last; new ones go above them.
          how === 'above' || line.category.isSystem
          ? 'before'
          : 'after',
    })
    setEdit('')
    setTarget('new')
    setMessage(null)
    setMode('insert')
  }

  async function commitNew(more: boolean) {
    if (!draft) return
    const name = edit.trim()
    if (!name) {
      setDraft(null)
      setMode('normal')
      return
    }
    const place = draft.place
    setSaving(true)
    const made = await categoryApi.create({ ...place, name })
    setSaving(false)
    if ('error' in made) return say(made.error, 'error')
    let id = made.id
    remember({
      label: `新增「${name}」`,
      undo: () => categoryApi.remove(id),
      redo: async () => {
        const again = await categoryApi.create({ ...place, name })
        if ('error' in again) return again.error
        id = again.id
        return null
      },
    })
    setCursorId(made.id)
    setCol(NAME)
    say(`已新增「${name}」`)
    if (more) {
      // Enter goes on to the next one, as `o` does in Vim.
      setDraft({
        place: { ...place, index: place.index + 1 },
        anchorId: made.id,
        where: 'after',
      })
      setEdit('')
    } else {
      setDraft(null)
      setMode('normal')
    }
  }

  /** `clear` empties the name, or starts it with what was typed. */
  function startRename(index: number, clear: boolean | string = false) {
    const line = lines.at(index)
    if (!mayManage() || !line) return
    const c = categoriesOf([line]).at(0)
    if (!c) return say(line.category ? '這是系統類別，不能改名' : '這是標題列')
    setCursorId(line.id)
    setCaretPoint(null)
    setEdit(typeof clear === 'string' ? clear : clear ? '' : c.name)
    setTarget('rename')
    setMessage(null)
    setMode('insert')
  }

  function commitRename() {
    setMode('normal')
    const c = current?.category
    const name = edit.trim()
    if (!c || !name || name === c.name) return
    void record(
      {
        label: `「${c.name}」改名`,
        undo: updateAll([{ id: c.id, set: { name: c.name } }]),
        redo: updateAll([{ id: c.id, set: { name } }]),
      },
      `「${c.name}」改名為「${name}」`,
    )
  }

  /**
   * `d` on the name column: deletes the categories with what is under them,
   * and keeps them for `p`, which puts them back where the cursor is. Those
   * with money stay where they are (ADR-060), and `p` moves them.
   */
  async function cutCategories(sel: Array<BudgetLine>) {
    if (!mayManage()) return
    const nodes = nodesOf(sel)
    if (nodes.length === 0) return say('選取的範圍裡沒有類別')
    const gone = new Set(topDown(nodes).map((n) => n.id))
    const last = sel.length ? lines.indexOf(sel[sel.length - 1]) : row
    const next =
      lines.slice(last + 1).find((l) => !gone.has(l.id)) ??
      lines.slice(0, lines.indexOf(sel[0])).findLast((l) => !gone.has(l.id))

    setSaving(true)
    const first = await deleteNodes(categoryApi, nodes)
    setSaving(false)
    yank.current = { amounts: [], nodes, allocations: new Map(), cut: true }
    let deleted = first.deleted
    if (deleted.length > 0) {
      remember({
        label: `刪除 ${deleted.length} 個類別`,
        redo: async () => {
          const again = await deleteNodes(categoryApi, nodes)
          deleted = again.deleted
          return deleted.length > 0 ? null : again.error
        },
        undo: () => restoreNodes(categoryApi, deleted),
      })
    }
    const kept = nodes.filter((n) => n.id).map((n) => `「${n.name}」`)
    if (kept.length === 0) {
      say(`已刪除 ${deleted.length} 個類別（p 貼上，u 復原）`)
      if (next) setCursorId(next.id)
    } else {
      say(
        `${deleted.length > 0 ? `已刪除 ${deleted.length} 個類別；` : ''}${kept.join('')}有交易或預算，留在原處：p 可以搬到游標下面，:archive 可以封存`,
        deleted.length > 0 ? 'info' : 'error',
      )
    }
  }

  /**
   * `p` on the name column: copies (with the allocations they were yanked
   * with, into the cursor's month) or, after `d`, the cut categories moved
   * back in.
   */
  async function pasteCategories(y: Yank, above: boolean) {
    if (!mayManage() || !current) return
    const place = newPlace(categories, current, above ? 'above' : 'below')
    if (!place) return
    if (y.nodes.some((n) => n.kind !== place.kind))
      return say('支出類別和收入類別不能互相貼上', 'error')
    const into = month
    let pasted: Pasted = { created: [], moved: [] }
    let allocated: Array<Allocation> = []
    const doPaste = async () => {
      const r = y.cut
        ? await pasteCut(categoryApi, latest.current, y.nodes, place)
        : await pasteCopy(categoryApi, latest.current, y.nodes, place)
      pasted = r.pasted
      if (r.error) return r.error
      allocated = y.cut
        ? []
        : pasted.created.flatMap((n) => {
            const amount = y.allocations.get(n.sourceId)
            return n.id && amount ? [{ categoryId: n.id, amount }] : []
          })
      if (allocated.length === 0) return null
      const e = await allocate(into, allocated)
      if (!e) return null
      allocated = []
      return `類別貼上了，但分配沒有帶過去：${e}`
    }
    setSaving(true)
    const error = await doPaste()
    setSaving(false)
    const changed = pasted.created.length + pasted.moved.length
    if (changed > 0)
      remember({
        label: `貼上 ${y.nodes.length} 個類別`,
        redo: doPaste,
        undo: async () => {
          // Categories with money cannot be deleted: clear it first.
          if (allocated.length > 0) {
            const e = await allocate(
              into,
              allocated.map((a) => ({ ...a, amount: 0 })),
            )
            if (e) return e
          }
          return unpaste(categoryApi, pasted)
        },
      })
    if (error) return say(error, 'error')
    const firstId = y.cut ? y.nodes[0]?.id : pasted.created[0]?.id
    if (firstId) setCursorId(firstId)
    setCol(NAME)
    say(
      y.cut
        ? `已把 ${y.nodes.length} 個類別搬到這裡`
        : allocated.length > 0
          ? `已貼上 ${y.nodes.length} 個類別，${monthLabel(into)}的分配也帶過來了`
          : `已貼上 ${y.nodes.length} 個類別`,
    )
  }

  // ---------- d p, by the cursor's column

  function deleteLines(sel: Array<BudgetLine>) {
    if (onName) void cutCategories(sel)
    else cutAmounts(sel)
  }

  function put(above: boolean, from = row) {
    const y = yank.current
    if (!y) return say('還沒有複製任何東西：先用 yy 或 dd')
    if (onName) {
      if (y.nodes.length === 0)
        return say('暫存裡沒有類別：在類別欄用 yy 或 dd，或到分配欄貼上金額')
      void pasteCategories(y, above)
    } else {
      if (y.amounts.length === 0)
        return say(
          '暫存裡沒有分配金額：在分配欄用 yy 或 dd，或到類別欄貼上類別',
        )
      pasteAmounts(y.amounts, from)
    }
  }

  /** `J` / `K`: trade places with the next or previous shown sibling. */
  function swap(line: BudgetLine | undefined, step: 1 | -1) {
    if (!mayManage() || !line) return
    const c = categoriesOf([line]).at(0)
    if (!c) return say('這一行不能移動')
    const parentId = c.parentId ?? null
    const siblings = siblingsOf(categories, parentId, c.kind)
    const shown = new Set(lines.map((l) => l.id))
    const from = siblings.findIndex((s) => s.id === c.id)
    let to = from + step
    while (to >= 0 && to < siblings.length && !shown.has(siblings[to].id))
      to += step
    if (to < 0 || to >= siblings.length)
      return say(step > 0 ? '已經是這一層的最後一個' : '已經是這一層的第一個')
    const move = {
      id: c.id,
      to: { parentId, index: to },
      from: { parentId, index: from },
    }
    void record({
      label: `移動「${c.name}」`,
      redo: moveAll([move], 'to'),
      undo: moveAll([move], 'from'),
    })
  }

  /** Top-most categories of `sel` under one parent, or null (with a message). */
  function siblingNodes(sel: Array<BudgetLine>): Array<CategoryNode> | null {
    if (!mayManage()) return null
    const nodes = nodesOf(sel)
    if (nodes.length === 0) {
      say('選取的範圍裡沒有類別')
      return null
    }
    if (nodes.some((n) => n.parentId !== nodes[0].parentId)) {
      say('選取的類別不在同一層：一層一層搬')
      return null
    }
    return nodes
  }

  /** `>>`: into the shown sibling above, as its last subcategories. */
  function indent(sel: Array<BudgetLine>) {
    const nodes = siblingNodes(sel)
    if (!nodes) return
    const { parentId, kind } = nodes[0]
    const ids = new Set(nodes.map((n) => n.id))
    const shown = new Set(lines.map((l) => l.id))
    const into = siblingsOf(categories, parentId, kind)
      .slice(0, Math.max(0, nodes[0].index))
      .findLast((s) => shown.has(s.id) && !ids.has(s.id))
    if (!into) return say('上面沒有同一層的類別可以放進去')
    const end = siblingsOf(categories, into.id, kind).length
    const moves = nodes.map((n, k) => ({
      id: n.id ?? '',
      to: { parentId: into.id, index: end + k },
      from: { parentId, index: n.index },
    }))
    const names = nodes.map((n) => `「${n.name}」`).join('')
    void record(
      {
        label: `${names}放進「${into.name}」`,
        redo: moveAll(moves, 'to'),
        undo: moveAll(moves, 'from'),
      },
      `${names}放進「${into.name}」底下`,
    )
  }

  /** `<<`: out of their parent, right after it. */
  function outdent(sel: Array<BudgetLine>) {
    const nodes = siblingNodes(sel)
    if (!nodes) return
    const { parentId, kind } = nodes[0]
    const parent = categories.find((p) => p.id === parentId)
    if (!parent) return say('已經在最上層')
    const grand = parent.parentId ?? null
    const after =
      siblingsOf(categories, grand, kind).findIndex((s) => s.id === parent.id) +
      1
    const moves = nodes.map((n, k) => ({
      id: n.id ?? '',
      to: { parentId: grand, index: after + k },
      from: { parentId, index: n.index },
    }))
    const names = nodes.map((n) => `「${n.name}」`).join('')
    void record(
      {
        label: `${names}移出「${parent.name}」`,
        redo: moveAll(moves, 'to'),
        undo: moveAll(moves, 'from'),
      },
      `${names}移出「${parent.name}」`,
    )
  }

  /** Shared or separate budgets for the subcategories (ADR-061). */
  function toggleShare(sel: Array<BudgetLine>) {
    if (!mayManage()) return
    const parents = sel
      .filter((l) => l.hasChildren && l.section === 'expense')
      .flatMap((l) => categoriesOf([l]))
    if (parents.length === 0)
      return say('沒有子類別的類別不用選：有子類別才能選擇共用或各自預算')
    // All shared become separate; otherwise all share.
    const pooled = !parents.every((c) => c.pooled)
    const names = parents.map((c) => `「${c.name}」`).join('')
    void record(
      {
        label: `${names}${pooled ? '共用' : '各自'}預算`,
        redo: updateAll(parents.map((c) => ({ id: c.id, set: { pooled } }))),
        undo: updateAll(
          parents.map((c) => ({ id: c.id, set: { pooled: c.pooled } })),
        ),
      },
      pooled ? `${names}的子類別共用它的預算` : `${names}的子類別各自有預算`,
    )
  }

  function toggleArchive(sel: Array<BudgetLine>) {
    if (!mayManage()) return
    const cats = categoriesOf(sel)
    if (cats.length === 0) return say('選取的範圍裡沒有類別')
    const archived = !cats.every((c) => c.archived)
    const names =
      cats.length === 1 ? `「${cats[0].name}」` : `${cats.length} 個類別`
    void record(
      {
        label: `${archived ? '封存' : '取消封存'}${names}`,
        redo: updateAll(cats.map((c) => ({ id: c.id, set: { archived } }))),
        undo: updateAll(
          cats.map((c) => ({ id: c.id, set: { archived: c.archived } })),
        ),
      },
      archived
        ? `已封存${names}（:archived 顯示已封存的類別）`
        : `已取消封存${names}`,
    )
  }

  // ---------- labels (ADR-164)

  /** Why a line's labels cannot be changed, or null when they can. */
  function labelLocked(line: BudgetLine): string | null {
    if (line.kind === 'label') return '標籤的合計是算出來的：到類別的標籤欄修改'
    if (!line.category) return '這是標題列'
    if (line.category.isSystem) return '這是系統類別，不能加標籤'
    if (line.section !== 'expense') return '只有支出類別有標籤'
    if (!canManage) return '只有帳本的擁有者能修改類別'
    return null
  }

  /** The categories of `sel` whose labels may be changed, in line order. */
  function labelableOf(sel: Array<BudgetLine>): Array<Category> {
    return sel.flatMap((l) =>
      l.category && labelLocked(l) === null ? [l.category] : [],
    )
  }

  /** Sets the labels of categories, as one undo step. */
  function setLabels(
    set: Array<{ category: Category; labels: Array<string> }>,
    done: string,
  ) {
    const changes = set.filter((x) => !sameLabels(x.category.labels, x.labels))
    if (changes.length === 0) return say('標籤沒有改變')
    void record(
      {
        label: '標籤',
        redo: updateAll(
          changes.map((x) => ({
            id: x.category.id,
            set: { labels: x.labels },
          })),
        ),
        undo: updateAll(
          changes.map((x) => ({
            id: x.category.id,
            set: { labels: x.category.labels },
          })),
        ),
      },
      done,
    )
  }

  /** Clears the labels of the categories of `sel` (the menu, `:labels`). */
  function clearLabels(sel: Array<BudgetLine>) {
    if (!mayManage()) return
    const cats = labelableOf(sel).filter((c) => c.labels.length > 0)
    if (cats.length === 0) return say('選取的類別沒有標籤')
    setLabels(
      cats.map((category) => ({ category, labels: [] })),
      `已清除 ${cats.length} 個類別的標籤（u 可以復原）`,
    )
  }

  /** `:labels 車 稅`: the categories of `sel` get those labels; none clears them. */
  function labelCommand(arg: string, sel: Array<BudgetLine>) {
    if (!mayManage()) return
    let picked: Array<string> = []
    for (const word of arg.split(/[\s・、,]+/).filter(Boolean)) {
      const next = takeLabel(picked, word)
      if (typeof next === 'string') return say(next, 'error')
      picked = next
    }
    if (picked.length === 0) return clearLabels(sel)
    const cats = labelableOf(sel)
    if (cats.length === 0)
      return say(
        sel.length > 1
          ? '選取的範圍裡沒有可以加標籤的類別'
          : (sel[0] && labelLocked(sel[0])) || '這一行不能加標籤',
        'error',
      )
    setLabels(
      cats.map((category) => ({ category, labels: picked })),
      cats.length === 1
        ? `「${cats[0].name}」的標籤：${labelsText(picked)}`
        : `${cats.length} 個類別的標籤都改成「${labelsText(picked)}」`,
    )
  }

  /**
   * Opens the labels picker on line `index`: the labels as chips, the
   * field finding more. `clear` starts with none (`c`), or with what was
   * typed in the field.
   */
  function startLabels(index: number, clear: boolean | string = false) {
    const line = lines.at(index)
    if (!line) return
    const why = labelLocked(line)
    if (why || !line.category) return say(why ?? '這是標題列')
    setCursorId(line.id)
    setCaretPoint(null)
    setLabelPick(clear === true ? [] : line.category.labels)
    setEdit(typeof clear === 'string' ? clear : '')
    setLabelAt(0)
    setNavigated(false)
    setTarget('labels')
    setBulk(false)
    setMode('insert')
    labelHint()
  }

  function labelHint() {
    say(
      standard
        ? '打字找標籤，Enter 加入；清單沒有的會新增；Backspace 拿掉最後一個；什麼都沒打時 Enter 或 Tab 完成，Esc 放棄'
        : '打字找標籤，Enter 加入；清單沒有的會新增；Backspace 拿掉最後一個；Tab 或 Esc 完成',
    )
  }

  /** The label options for what is typed. */
  function labelChoices() {
    return mode === 'insert' && target === 'labels' && labelPick
      ? labelOptions(usedLabels(categories), labelPick, edit)
      : []
  }

  /** Adds option `index` (or, with none, what is typed) to the picked labels. */
  function addLabel(index: number | null) {
    if (!labelPick) return
    const option = index === null ? null : labelChoices().at(index)
    const next = takeLabel(labelPick, option ? option.value : edit)
    if (typeof next === 'string') return say(next, 'error')
    setLabelPick(next)
    setEdit('')
    setLabelAt(0)
    setNavigated(false)
    labelHint()
  }

  function removeLabel(label: string) {
    if (!labelPick) return
    setLabelPick(labelPick.filter((l) => l !== label))
  }

  /**
   * Takes the picked labels (and what is still typed); false, with a
   * message, when what is typed cannot be a label.
   */
  function commitLabels(): boolean {
    if (!labelPick) return true
    let picked = labelPick
    if (edit.trim() !== '') {
      const next = takeLabel(picked, edit)
      if (typeof next === 'string') {
        say(next, 'error')
        return false
      }
      picked = next
    }
    setLabelPick(null)
    setEdit('')
    const c = current?.category
    if (!c) return true
    setLabels(
      [{ category: c, labels: picked }],
      picked.length
        ? `「${c.name}」的標籤：${labelsText(picked)}`
        : `已清除「${c.name}」的標籤`,
    )
    return true
  }

  /** Keys in the labels picker (both modes come here). */
  function runLabels(k: Key): boolean {
    const options = labelChoices()
    const choosing = options.length > 0 && (edit.trim() !== '' || navigated)
    switch (k) {
      case '<C-n>':
      case '<Down>':
        setLabelAt(nextPick(options.length, choosing ? labelAt : -1, 1))
        setNavigated(true)
        return true
      case '<C-p>':
      case '<Up>':
        setLabelAt(nextPick(options.length, choosing ? labelAt : -1, -1))
        setNavigated(true)
        return true
      case '<CR>':
        if (choosing) addLabel(Math.min(labelAt, options.length - 1))
        else if (edit.trim() !== '') addLabel(null)
        else if (commitLabels()) setMode('normal')
        return true
      case '<Tab>':
      case '<S-Tab>':
      case '<Esc>':
        if (commitLabels()) setMode('normal')
        return true
      case '<C-c>':
        cancelInsert()
        say('已取消編輯標籤')
        return true
      case '<BS>':
        if (edit !== '' || !labelPick) return false
        if (labelPick.length > 0) removeLabel(labelPick[labelPick.length - 1])
        return true
      default:
        if ([...k].length === 1) {
          setEdit((e) => e + k)
          setLabelAt(0)
          setNavigated(false)
          return true
        }
        return false
    }
  }

  /** Keys in the labels picker in standard mode; true when taken. */
  function standardLabelKey(e: React.KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
        return runLabels('<Down>')
      case 'ArrowUp':
        return runLabels('<Up>')
      case 'Enter':
        return runLabels('<CR>')
      case 'Backspace':
        return runLabels('<BS>')
      case 'Escape':
        cancelInsert()
        return true
      case 'Tab':
        if (commitLabels()) setMode('normal')
        return true
    }
    return false
  }

  /** The menu's actions and their keys share this. */
  function act(action: LineAction, index: number) {
    const line = lines.at(index)
    if (!line) return
    setCursorId(line.id)
    switch (action) {
      case 'below':
      case 'above':
      case 'child':
        return openDraft(action, line)
      case 'rename':
        setCol(NAME)
        return startRename(index)
      case 'down':
        return swap(line, 1)
      case 'up':
        return swap(line, -1)
      case 'indent':
        return indent([line])
      case 'outdent':
        return outdent([line])
      case 'share':
        return toggleShare([line])
      case 'archive':
        return toggleArchive([line])
      case 'delete':
        setCol(NAME)
        return void cutCategories([line])
      case 'labels':
        return openSetting(index, 'labels')
      case 'base':
        return openSetting(index, 'base')
    }
  }

  // ---------- what an action acts on (ADR-154)

  /** The ticked lines (standard mode), else the selection or the cursor's line. */
  function targetLines(): Array<BudgetLine> {
    if (standard && ticked.size > 0)
      return lines.filter((l) => ticked.has(l.id))
    return selection()
  }

  /** Ticks or unticks a line; `extend` ticks every line from the last one ticked. */
  function tickLine(index: number, extend: boolean) {
    const line = lines.at(index)
    if (!line) return
    const from = ticked.size === 0 ? row : tickFrom.current
    setTicked((prev) => {
      const next = new Set(prev)
      if (extend) {
        const [a, b] = [Math.min(from, index), Math.max(from, index)]
        for (const l of lines.slice(a, b + 1))
          if (l.kind !== 'section' && l.kind !== 'label') next.add(l.id)
      } else if (next.has(line.id)) next.delete(line.id)
      else next.add(line.id)
      return next
    })
    if (!extend) tickFrom.current = index
  }

  /** Delete: the envelopes' allocations of the cursor's month go to 0. */
  function clearAllocations(sel: Array<BudgetLine>) {
    const env = envelopesOf(sel)
    if (env.length === 0) return say('選取的範圍裡沒有預算')
    setAllocations(
      env.map((line) => ({ line, amount: 0 })),
      `已清除 ${env.length} 個預算${monthName}的分配（u 可以復原）`,
    )
  }

  /**
   * Lines as spreadsheet text: the name, then the cursor's month's
   * allocation, spending and balance, so they paste into another month by
   * name (`pastePlan`).
   */
  function linesText(sel: Array<BudgetLine>): string {
    const money = (n: number) => amountInputValue(n, minorUnits)
    return toTsv(
      sel.map((l) => [
        l.path || l.name,
        money(l.allocated),
        money(l.activity),
        money(l.balance),
      ]),
    )
  }

  /** Copies the lines to the clipboard, and keeps them for pasting categories. */
  function copyLines(sel: Array<BudgetLine>, clipboard?: DataTransfer) {
    if (sel.length === 0) return
    const text = linesText(sel)
    copiedText.current = text
    yankLines(sel)
    if (clipboard) clipboard.setData('text/plain', text)
    else
      navigator.clipboard
        .writeText(text)
        .catch(() => say('無法寫入剪貼簿', 'error'))
  }

  /**
   * Pastes spreadsheet lines into the cursor's month (`pastePlan`); the
   * page's own copy pasted on the name column puts the categories in.
   */
  function pasteText(text: string) {
    if (onName && yank.current && text === copiedText.current) return put(false)
    const rows = parseTsv(text)
    if (rows.length === 0) return say('剪貼簿裡沒有可以貼上的內容')
    const plan = pastePlan(lines, rows, row, (t) => evalAmount(t, minorUnits))
    const notes = [
      ...(plan.missing.length > 0
        ? [`找不到${plan.missing.map((n) => `「${n}」`).join('')}`]
        : []),
      ...(plan.unread > 0 ? [`${plan.unread} 行沒有金額`] : []),
    ]
    if (plan.set.length === 0)
      return say(
        notes.length > 0
          ? `沒有貼上：${notes.join('；')}`
          : '游標下面沒有預算可以貼上',
        'error',
      )
    setAllocations(
      plan.set,
      `已貼上 ${plan.set.length} 個預算${monthName}的分配${
        notes.length > 0 ? `；${notes.join('；')}` : ''
      }（u 可以復原）`,
    )
  }

  /** 貼上 from the menu: the clipboard when it may be read, else what was copied. */
  async function pasteFromMenu() {
    let text = ''
    try {
      text = await navigator.clipboard.readText()
    } catch {
      // Not allowed to read it: what the page copied, if anything.
    }
    if (text) return pasteText(text)
    if (yank.current) return put(false)
    say('讀不到剪貼簿：用 Ctrl-V 貼上', 'error')
  }

  /** Saves what is being typed, as clicking away does; false to stay. */
  function leaveInsert(): boolean {
    if (mode !== 'insert') return true
    if (target === 'new') {
      void commitNew(false)
      return false
    }
    if (target === 'rename') {
      commitRename()
      return true
    }
    if (target === 'labels') {
      if (!commitLabels()) return false
      setMode('normal')
      return true
    }
    if (target === 'base') {
      if (!commitBase()) return false
      setMode('normal')
      return true
    }
    if (!commit()) return false
    setMode('normal')
    return true
  }

  /** Whether the name of a line may be typed over. */
  function renamable(line: BudgetLine): boolean {
    return canManage && !!line.category && !line.category.isSystem
  }

  /** A click in line `i`, in column `column`. */
  function pickLine(i: number, column: Column, p: Click) {
    const line = lines.at(i)
    if (!line || mode === 'command') return
    // Clicking away saves what was typed, as Esc does.
    if (!leaveInsert()) return
    setCol(column)
    if (standard) {
      setMode('normal')
      setCursorId(line.id)
      if (p.extend || p.toggle) return tickLine(i, p.extend)
      const edits =
        p.cell && (column === NAME ? renamable(line) : line.kind === 'envelope')
      if (!edits) return void gridRef.current?.focus({ preventScroll: true })
      if (column === NAME) startRename(i)
      else startInsertAt(column, i)
      // The caret goes where the click was.
      setCaretPoint({ x: p.x, y: p.y })
      return
    }
    if (p.extend && current) {
      // Shift-click selects from the cursor, as in the register.
      if (mode !== 'visual') setAnchorId(current.id)
      setCursorId(line.id)
      setMode('visual')
      return
    }
    setMode('normal')
    setCursorId(line.id)
    if (p.enter) {
      if (column === NAME) startRename(i)

      // The lines of the month clicked, not the cursor's.
      else startInsertAt(column, i)
    } else gridRef.current?.focus({ preventScroll: true })
  }

  /**
   * A click on setting `at` under line `i`: the cursor goes there; a click
   * on its value edits it (Vim mode: a double click, or a tick box).
   */
  function pickSetting(i: number, key: CategorySettingKey, p: Click) {
    const line = lines.at(i)
    const s = line
      ? categorySettings(line).find((x) => x.key === key)
      : undefined
    if (!line || !s || mode === 'command') return
    if (!leaveInsert()) return
    if (mode === 'visual') endVisual()
    setMode('normal')
    setCursorId(line.id)
    setSub({ id: line.id, key: s.key })
    if (p.cell && (standard || p.enter || s.toggle)) {
      editSetting(line, s)
      setCaretPoint(s.toggle ? null : { x: p.x, y: p.y })
    } else gridRef.current?.focus({ preventScroll: true })
  }

  /** A right click in line `i`: the menu acts on it, or on what it is part of. */
  function contextLine(i: number, column: Column) {
    const line = lines.at(i)
    if (!line || mode === 'command') return
    if (!leaveInsert()) return
    setCol(column)
    if (standard) {
      if (!ticked.has(line.id)) setTicked(new Set())
    } else if (mode === 'visual') {
      if (range && i >= range.from && i <= range.to) return
      endVisual()
    }
    setCursorId(line.id)
  }

  /** Keys on the grid in standard mode: a spreadsheet's, not Vim's (ADR-155). */
  function standardKey(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return
    const k = e.key
    const ctrl = e.ctrlKey || e.metaKey
    const done = (fn: () => unknown) => {
      e.preventDefault()
      setMessage((m) => (m?.tone === 'error' ? m : null))
      void fn()
    }
    if (ctrl) {
      switch (k.toLowerCase()) {
        case 'z':
          return done(e.shiftKey ? redo : undo)
        case 'y':
          return done(redo)
        case 'a':
          return done(() => setTicked(new Set(tickable.map((l) => l.id))))
        case 's':
          return done(() => save())
      }
      // Ctrl-C and Ctrl-V are the copy and paste events' (onCopy, onPaste).
      return
    }
    const page = Math.max(
      1,
      Math.floor((scrollRef.current?.clientHeight ?? 320) / ROW_HEIGHT),
    )
    const left = () => (setting ? side(-1) : setCol(stepCol(-1)))
    const right = () => (setting ? side(1) : setCol(stepCol(1)))
    switch (k) {
      case 'ArrowDown':
        return done(() => down(1))
      case 'ArrowUp':
        return done(() => up(1))
      case 'ArrowLeft':
        return done(left)
      case 'ArrowRight':
        return done(right)
      case 'Tab':
        return done(e.shiftKey ? left : right)
      case 'Home':
        return done(() => setCol(NAME))
      case 'End':
        return done(() => setCol(months.length - 1))
      case 'PageDown':
        return done(() => moveTo(row + page))
      case 'PageUp':
        return done(() => moveTo(row - page))
      case 'Enter':
      case 'F2':
        return done(() =>
          setting && current ? editSetting(current, setting) : startEdit(row),
        )
      case ' ':
        return done(() =>
          setting?.toggle && current
            ? editSetting(current, setting)
            : tickLine(row, e.shiftKey),
        )
      case 'Delete':
      case 'Backspace':
        if (setting && current) {
          const line = current
          return done(() =>
            setting.key === 'base'
              ? changeBase(line, 0)
              : setting.key === 'labels'
                ? clearLabels([line])
                : undefined,
          )
        }
        return done(() =>
          onName
            ? say('刪除類別請用右鍵選單')
            : clearAllocations(targetLines()),
        )
      case 'Escape':
        return done(() => {
          setTicked(new Set())
          setMessage(null)
        })
      case ':':
        // The command line stays in standard mode (ADR-155), on the ticked lines.
        return done(() => {
          commandLines.current = ticked.size > 0 ? targetLines() : null
          setCommand('')
          setMode('command')
        })
    }
    // Typing starts editing the cell with what was typed.
    if ([...k].length === 1 && !e.altKey) {
      if (saving) return done(() => say('儲存中…'))
      if (setting && current) {
        const line = current
        return done(() =>
          setting.toggle ? undefined : editSetting(line, setting, k),
        )
      }
      return done(() => startEdit(row, k))
    }
  }

  /** Keys in a cell editor in standard mode. */
  function standardEditKey(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return
    if (target === 'labels') {
      if (standardLabelKey(e)) e.preventDefault()
      return
    }
    if (target === 'base') {
      if (e.key === 'Escape') {
        e.preventDefault()
        return cancelInsert()
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        if (commitBase()) setMode('normal')
      }
      return
    }
    const k = e.key
    if (k === 'Escape') {
      e.preventDefault()
      return cancelInsert()
    }
    const moves =
      k === 'Enter' ||
      k === 'Tab' ||
      (target === 'allocate' && (k === 'ArrowUp' || k === 'ArrowDown'))
    if (!moves) return
    e.preventDefault()
    if (saving) return
    if (target === 'new') return void commitNew(k === 'Enter')
    const back = e.shiftKey || k === 'ArrowUp'
    const many = bulk
    if (!leaveInsert() || many) return
    // Enter and the arrows go down or up a line, Tab across, not editing,
    // as a spreadsheet does; typing there edits.
    if (k !== 'Tab') return moveTo(row + (back ? -1 : 1))
    setCol(stepCol(back ? -1 : 1))
  }

  // ---------- the transactions behind a line (ADR-194)

  /** The query of a line's 活動 in a month (the cursor's); null for a heading. */
  function activityOf(line: BudgetLine, of = month): string | null {
    if (line.id.startsWith(LABEL_LINE))
      return activityQuery('label', line.name, of)
    // 支出 and 收入: every category of the kind.
    if (line.kind === 'section') return activityQuery('kind', line.section, of)
    if (line.kind === 'label' || !line.category) return null
    return activityQuery('cat', line.path, of)
  }

  /**
   * gx, or a click on the 花費 amount (as Actual Budget's): the register of
   * every on-budget account, filtered to the line in the month.
   */
  function openActivity(line: BudgetLine, of = month) {
    const query = activityOf(line, of)
    if (!query) return say('游標移到類別或標籤上，再按 gx 看那個月的交易')
    if (!onOpenActivity) return
    if (statuses.get(line.id) === 'new')
      return say('這個類別還沒儲存，還沒有交易')
    onOpenActivity(query)
  }

  // ---------- the context menu (both modes)

  function lineMenu() {
    const sel = targetLines()
    const one = sel.length === 1 ? sel[0] : null
    const index = one ? lines.indexOf(one) : -1
    const env = envelopesOf(sel)
    const cats = canManage ? categoriesOf(sel) : []
    const parents = sel
      .filter((l) => l.hasChildren && l.section === 'expense')
      .flatMap((l) => (canManage ? categoriesOf([l]) : []))
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    // Visual mode ends first, as the keys end it.
    const menuDo = (fn: () => unknown) => () => {
      if (mode === 'visual') endVisual()
      void fn()
    }
    const count = cats.length > 1 ? ` ${cats.length} 個類別` : ''
    return (
      <ContextMenuContent
        className="w-60"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          closeMenu()
        }}
      >
        <ContextMenuItem
          disabled={sel.length === 0}
          onSelect={menuDo(() => copyLines(sel))}
        >
          {sel.length > 1 ? `複製 ${sel.length} 行` : '複製'}
          {keys('yy', 'Ctrl-C')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={menuDo(pasteFromMenu)}>
          貼上{keys('p', 'Ctrl-V')}
        </ContextMenuItem>
        {one && onOpenActivity && activityOf(one) && (
          <ContextMenuItem onSelect={menuDo(() => openActivity(one))}>
            查看{monthName}的交易{keys('gx')}
          </ContextMenuItem>
        )}
        {env.length > 0 && (
          <>
            <ContextMenuItem onSelect={menuDo(() => clearAllocations(sel))}>
              清除{monthName}的分配{keys('dd', 'Delete')}
            </ContextMenuItem>
            {env.some(offTarget) && (
              <ContextMenuItem onSelect={menuDo(() => fill(sel, true, false))}>
                照目標分配{keys(':fill')}
              </ContextMenuItem>
            )}
          </>
        )}
        {canManage && one && one.kind === 'section' && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={menuDo(() => openDraft('child', one))}>
              新增{one.name}類別{keys('A')}
            </ContextMenuItem>
          </>
        )}
        {one && renamable(one) && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={menuDo(() => openDraft('below', one))}>
              在下面新增類別{keys('o')}
            </ContextMenuItem>
            {one.depth < 3 && (
              <ContextMenuItem onSelect={menuDo(() => openDraft('child', one))}>
                新增子類別{keys('A')}
              </ContextMenuItem>
            )}
            <ContextMenuItem
              onSelect={menuDo(() => {
                setCol(NAME)
                startRename(index)
              })}
            >
              改名{keys('i', 'F2')}
            </ContextMenuItem>
            {labelLocked(one) === null && (
              <ContextMenuItem
                onSelect={menuDo(() => openSetting(index, 'labels'))}
              >
                編輯標籤{keys('zo')}
              </ContextMenuItem>
            )}
            {one.kind === 'envelope' && (
              <ContextMenuItem onSelect={menuDo(() => act('base', index))}>
                設定每月基本額{keys('zo')}
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={menuDo(() => swap(one, -1))}>
              上移{keys('K')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={menuDo(() => swap(one, 1))}>
              下移{keys('J')}
            </ContextMenuItem>
          </>
        )}
        {cats.length > 0 && (
          <>
            {!one && <ContextMenuSeparator />}
            <ContextMenuItem onSelect={menuDo(() => indent(sel))}>
              放進上面的類別{keys('>>')}
            </ContextMenuItem>
            {cats.some((c) => c.parentId) && (
              <ContextMenuItem onSelect={menuDo(() => outdent(sel))}>
                移出一層{keys('<<')}
              </ContextMenuItem>
            )}
            {parents.length > 0 && (
              <ContextMenuCheckboxItem
                checked={parents.every((c) => c.pooled)}
                onCheckedChange={menuDo(() => toggleShare(sel))}
              >
                子類別共用預算
              </ContextMenuCheckboxItem>
            )}
            {labelableOf(sel).some((c) => c.labels.length > 0) && (
              <ContextMenuItem onSelect={menuDo(() => clearLabels(sel))}>
                清除標籤{count}
                {keys(':labels')}
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={menuDo(() => toggleArchive(sel))}>
              {cats.every((c) => c.archived) ? '取消封存' : '封存'}
              {count}
            </ContextMenuItem>
            <ContextMenuItem
              variant="destructive"
              onSelect={menuDo(() => {
                setCol(NAME)
                return cutCategories(sel)
              })}
            >
              刪除{count || '類別'}
              {keys('dd')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    )
  }

  // ---------- visual mode (linewise, like the register's V)

  function selection(): Array<BudgetLine> {
    return range
      ? lines.slice(range.from, range.to + 1)
      : current
        ? [current]
        : []
  }

  function startVisual(fromId: string, toId: string) {
    setAnchorId(fromId)
    setCursorId(toId)
    setMode('visual')
  }

  function endVisual() {
    if (anchorId && cursorId)
      lastVisual.current = { anchorId, cursorId: cursorId }
    if (range) moveTo(range.from)
    setMode('normal')
  }

  /** Runs `fn` on the selection, and leaves visual mode at its top. */
  function onSelection(fn: (sel: Array<BudgetLine>) => unknown) {
    const sel = selection()
    endVisual()
    fn(sel)
  }

  // ---------- insert mode

  /** Edits an allocation in the month at column `m` (clicked there). */
  function startInsertAt(m: number, index: number) {
    startInsert(index, false, months[m]?.lines ?? lines)
  }

  /** `clear` empties the amount, or starts it with what was typed. */
  function startInsert(
    index: number,
    clear: boolean | string = false,
    from = lines,
  ) {
    const line = from.at(index)
    if (!line) return
    const why = notEditable(line)
    if (why) return say(why)
    setCursorId(line.id)
    setCaretPoint(null)
    setEdit(
      typeof clear === 'string'
        ? clear
        : clear || line.allocated === 0
          ? ''
          : amountInputValue(line.allocated, minorUnits),
    )
    setTarget('allocate')
    setBulk(false)
    setMessage(null)
    setMode('insert')
  }

  function startEdit(index: number, clear: boolean | string = false) {
    if (onName) startRename(index, clear)
    else startInsert(index, clear)
  }

  /** Visual `c` on the allocation column: one amount for every envelope. */
  function startBulk() {
    if (onName) {
      endVisual()
      return say('選取多行時只能一起改分配金額：先按 l 到分配欄')
    }

    const env = envelopesOf(selection())
    if (env.length === 0) {
      endVisual()
      return say('選取的範圍裡沒有預算')
    }
    setEdit('')
    setTarget('allocate')
    setBulk(true)
    setMessage(null)
    setMode('insert')
  }

  /** Saves what is typed; false (and a message) when it is not an amount. */
  function commit(): boolean {
    if (!current) return true
    const amount = evalAmount(edit, minorUnits)
    if (amount === null) {
      say(`「${edit}」不是金額`, 'error')
      return false
    }
    if (bulk) {
      const env = envelopesOf(selection())
      setBulk(false)
      if (range) moveTo(range.from)
      setAllocations(
        env.map((line) => ({ line, amount })),
        `${env.length} 個預算的${monthName}分配都改成 ${formatAmount(amount, minorUnits)}`,
      )
      return true
    }
    setAllocation(current, amount)
    return true
  }

  function cancelInsert() {
    setDraft(null)
    setBulk(false)
    setLabelPick(null)
    setEdit('')
    setMode('normal')
  }

  function runInsert(k: Key): boolean {
    if (target === 'labels') return runLabels(k)
    if (k === '<C-c>') {
      cancelInsert()
      return true
    }
    if (target === 'base') {
      switch (k) {
        case '<CR>':
        case '<Esc>':
        case '<Tab>':
        case '<S-Tab>':
          if (commitBase()) setMode('normal')
          return true
      }
      if ([...k].length === 1) {
        setEdit((e) => e + k)
        return true
      }
      return false
    }
    if (target === 'new' || target === 'rename') {
      switch (k) {
        case '<CR>':
        case '<Tab>':
        case '<Esc>':
          if (saving) return true
          if (target === 'rename') commitRename()
          else void commitNew(k !== '<Esc>')
          return true
      }
    } else {
      switch (k) {
        case '<CR>':
        case '<Esc>':
          if (commit()) setMode('normal')
          return true
        case '<Tab>':
        case '<S-Tab>': {
          if (bulk) {
            if (commit()) setMode('normal')
            return true
          }
          if (!commit()) return true
          const next = nextEnvelope(row, k === '<Tab>' ? 1 : -1)
          if (next === null) setMode('normal')
          else startInsert(next)
          return true
        }
      }
    }
    // Characters from a mapping are typed into the cell.
    if ([...k].length === 1) {
      setEdit((e) => e + k)
      return true
    }
    return false
  }

  // ---------- commands

  function runCommand(raw: string) {
    const cmd = raw.trim()
    const selected = commandLines.current
    const sel = selected ?? (current ? [current] : [])
    commandLines.current = null
    setMode('normal')
    setCommand('')
    const fund = /^fund\s+(.+)$/.exec(cmd)
    if (fund) {
      if (!current) return
      const why = notEditable(current)
      if (why) return say(why, 'error')
      const amount = evalAmount(fund[1], minorUnits)
      if (amount === null) return say(`「${fund[1]}」不是金額`, 'error')
      setAllocation(current, current.allocated + amount)
    } else if (cmd === 'copylast') {
      void copyLast()
    } else if (/^move(\s|$)/.test(cmd)) {
      moveMoney(cmd.slice(4).trim())
    } else if (/^cover(\s|$)/.test(cmd)) {
      coverGap(cmd.slice(5).trim())
    } else if (cmd === 'fill' || cmd === 'fill!') {
      fill(selected ?? lines, selected !== null, cmd === 'fill!')
    } else if (/^base(\s|$)/.test(cmd)) {
      base(cmd.slice(4).trim())
    } else if (/^labels?(\s|$)/.test(cmd)) {
      labelCommand(cmd.replace(/^labels?/, ''), sel)
    } else if (cmd === 'share') {
      toggleShare(sel)
    } else if (cmd === 'archive') {
      toggleArchive(sel)
    } else if (cmd === 'archived') {
      onToggleArchived()
    } else if (/^months?\s+[1-3]$/.test(cmd)) {
      const n = Number(cmd.slice(-1))
      say(onMonthCount(n) ?? `一次顯示 ${n} 個月`)
    } else if (/^months?\b/.test(cmd)) {
      say('一次可以顯示 1 到 3 個月，例如 :months 3', 'error')
    } else if (['w', 'wa', 'wq', 'x', 'up', 'update'].includes(cmd)) {
      void save()
    } else if (cmd === 'e!') {
      onDiscard()
      history.current = { undo: [], redo: [] }
      say('已放棄所有未儲存的變更')
    } else if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^\d+$/.test(cmd)) {
      moveTo(Number(cmd) - 1)
    } else if (cmd) {
      say(`不認得的指令：${cmd}`, 'error')
    }
  }

  function runCommandKey(k: Key): boolean {
    switch (k) {
      case '<CR>':
        runCommand(command)
        return true
      case '<Esc>':
      case '<C-c>':
        commandLines.current = null
        setMode('normal')
        setCommand('')
        return true
      case '<BS>':
        if (command !== '') return false
        commandLines.current = null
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

  // ---------- normal and visual mode

  const busyKeys = new Set([
    'i',
    'a',
    'c',
    's',
    'u',
    ':',
    'o',
    'O',
    'A',
    'p',
    'P',
    'J',
    'K',
    'y',
    'd',
    '>',
    '<',
  ])

  function runNormal(k: Key): boolean {
    const visual = mode === 'visual'
    const p = pending.current
    if (/^[0-9]$/.test(k) && !(k === '0' && p.count === '')) {
      p.count += k
      return true
    }
    const count = Math.max(1, Number(p.count || '1'))
    const done = (fn: () => unknown): true => {
      setMessage((m) => (m?.tone === 'error' ? m : null))
      void fn()
      pending.current = { count: '', op: '' }
      return true
    }
    if (saving && (busyKeys.has(k) || busyKeys.has(p.op))) {
      pending.current = { count: '', op: '' }
      say('儲存中…')
      return true
    }
    const half = Math.max(
      1,
      Math.floor((scrollRef.current?.clientHeight ?? 320) / ROW_HEIGHT / 2),
    )
    /** `count` lines from the cursor down, as `3dd` and `3yy` take. */
    const counted = () => lines.slice(row, row + count)

    if (p.op) {
      const op = p.op + k
      if (op === 'gg') return done(() => moveTo(p.count ? count - 1 : 0))
      if (!visual && (op === 'za' || op === 'zo' || op === 'zc'))
        return done(
          () =>
            current &&
            toggleDetails(
              current.id,
              op === 'zo',
              op === 'za' ? undefined : op === 'zo',
            ),
        )
      if (op === 'gx' && !visual)
        return done(() => current && openActivity(current))
      if (op === 'gt') return done(() => onMonth(count))
      if (op === 'gT') return done(() => onMonth(-count))
      if (op === 'gv' && !visual) {
        const last = lastVisual.current
        return done(() =>
          last
            ? startVisual(last.anchorId, last.cursorId)
            : say('還沒有選取過'),
        )
      }
      if (!visual) {
        if (op === 'dd') return done(() => deleteLines(counted()))
        if (op === 'yy') return done(() => yankLines(counted()))
        if (op === '>>') return done(() => indent(counted()))
        if (op === '<<') return done(() => outdent(counted()))
      }
      const dir = p.op === '<C-w>' ? windowDirection(k) : null
      if (dir) return done(() => movePane(dir, gridRef.current))
      pending.current = { count: '', op: '' }
      return true
    }

    // Motions, in normal and visual mode alike.
    switch (k) {
      case 'j':
      case '<Down>':
        return done(() => (visual ? moveTo(row + count) : down(count)))
      case 'k':
      case '<Up>':
        return done(() => (visual ? moveTo(row - count) : up(count)))
      // Across the name, the labels and each month's allocation, as the
      // register's columns.
      case 'h':
      case '<Left>':
        return done(() => (setting && !visual ? side(-1) : setCol(stepCol(-1))))
      case 'l':
      case '<Right>':
        return done(() => (setting && !visual ? side(1) : setCol(stepCol(1))))
      case '0':
      case '^':
        return done(() => setCol(NAME))
      case '$':
        return done(() => setCol(months.length - 1))
      case 'G':
        return done(() => moveTo(p.count ? count - 1 : lines.length - 1))
      case '<C-d>':
        return done(() => moveTo(row + half))
      case '<C-u>':
        return done(() => moveTo(row - half))
      case '<PageDown>':
      case '<C-f>':
        return done(() => moveTo(row + half * 2))
      case '<PageUp>':
      case '<C-b>':
        return done(() => moveTo(row - half * 2))
      case 'g':
      case 'z':
      case '<C-w>':
        pending.current = { count: p.count, op: k }
        return true
      case '?':
        return done(() => setHelp(true))
    }

    if (visual) {
      switch (k) {
        case '<Esc>':
        case 'V':
        case 'v':
          return done(endVisual)
        case 'o':
        case 'O':
          // To the other end of the selection.
          return done(() => {
            const other = lines.at(anchor)
            if (!other || !current) return
            setAnchorId(current.id)
            setCursorId(other.id)
          })
        case 'y':
          return done(() => onSelection(yankLines))
        case 'd':
        case 'x':
          return done(() => onSelection(deleteLines))
        case 'c':
        case 's':
          return done(startBulk)
        case 'p':
        case 'P':
          return done(() =>
            onSelection((sel) => put(k === 'P', lines.indexOf(sel[0]))),
          )
        case '>':
          return done(() => onSelection(indent))
        case '<':
          return done(() => onSelection(outdent))
        case ':':
          return done(() => {
            commandLines.current = selection()
            endVisual()
            setCommand('')
            setMode('command')
          })
        case 'J':
        case 'K':
          return done(() => say('選取多行時用 > < 或 d 再 p 搬移'))
        default:
          return false
      }
    }

    // On a setting under a line (ADR-165): i edits it; what acts on lines
    // waits for the cursor to go back to one.
    if (setting && current) {
      const line = current
      switch (k) {
        case 'i':
        case 'a':
        case '<CR>':
        case '<F2>':
          return done(() => editSetting(line, setting))
        case 'c':
        case 's':
          return done(() => editSetting(line, setting, true))
        case 'd':
        case 'y':
        case 'p':
        case 'P':
        case 'o':
        case 'O':
        case 'A':
        case 'J':
        case 'K':
        case '>':
        case '<':
        case 'V':
          return done(() =>
            say('游標在設定上：i 修改，zc 收起；要動類別先回到類別那一行'),
          )
      }
    }

    switch (k) {
      case 'd':
      case 'y':
      case '>':
      case '<':
        pending.current = { count: p.count, op: k }
        return true
      case 'V':
        return done(() => current && startVisual(current.id, current.id))
      case 'i':
      case 'a':
      case '<CR>':
      case '<F2>':
        return done(() => startEdit(row))
      case 'c':
      case 's':
        return done(() => startEdit(row, true))
      case 'o':
        return done(() => openDraft('below'))
      case 'O':
        return done(() => openDraft('above'))
      case 'A':
        return done(() => openDraft('child'))
      case 'p':
        return done(() => put(false))
      case 'P':
        return done(() => put(true))
      case 'J':
        return done(() => swap(current, 1))
      case 'K':
        return done(() => swap(current, -1))
      case 'u':
        return done(undo)
      case '<C-r>':
        return done(redo)
      case ':':
        return done(() => {
          setCommand('')
          setMode('command')
        })
      case '<C-s>':
      case '<D-s>':
        return done(() => void save())
      case '<Esc>':
        return done(() => setMessage(null))
      default:
        pending.current = { count: '', op: '' }
        return false
    }
  }

  const feed = useKeyFeed(keymap, 'budget', (k) => {
    if (mode === 'insert') return runInsert(k)
    if (mode === 'command') return runCommandKey(k)
    return runNormal(k)
  })

  // ---------- render

  const labelling = mode === 'insert' && target === 'labels' && !!labelPick
  const labelOpts = labelChoices()
  const editor = (label: string, numeric?: 'amount') => (
    <CellEditor
      inputRef={inputRef}
      value={edit}
      label={label}
      numeric={numeric}
      width={0}
      options={feed.waiting ? [] : labelOpts}
      pick={
        labelOpts.length > 0 && (edit.trim() !== '' || navigated)
          ? Math.min(labelAt, labelOpts.length - 1)
          : -1
      }
      enterHint={labelling ? 'Enter 完成' : undefined}
      caretPoint={caretPoint}
      chips={
        labelling
          ? labelPick.map((l) => (
              <LabelChip key={l} label={l} onRemove={() => removeLabel(l)} />
            ))
          : undefined
      }
      onChange={(value) => {
        setEdit(value)
        setLabelAt(0)
        setNavigated(false)
      }}
      onKeyDown={(e) =>
        standard
          ? standardEditKey(e)
          : feed.onInsertKeyDown(e, (n) =>
              setEdit(eraseBeforeCaret(inputRef.current, edit, n)),
            )
      }
      onChoose={(i) => addLabel(i)}
    />
  )

  const draftRow = draft && (
    <div
      key="draft"
      role="row"
      className="relative grid border-b border-rule/50 bg-accent/50 text-sm leading-normal"
      style={{ gridTemplateColumns: columns, height: ROW_HEIGHT }}
      data-cell-editor
    >
      <span
        aria-hidden
        className="flex items-center justify-center font-mono text-xs text-kraft"
      >
        +
      </span>
      <span
        role="gridcell"
        className="relative"
        style={{ paddingLeft: `${(draft.place.depth - 1) * 1.25}rem` }}
      >
        {editor(
          draft.place.kind === 'expense'
            ? '新的支出類別名稱'
            : '新的收入類別名稱',
        )}
      </span>
      <span
        className="flex items-center px-3 text-xs text-muted-foreground"
        style={{ gridColumn: '3 / -1' }}
      >
        {standard
          ? 'Enter 儲存並新增下一個 · 點別處儲存 · Esc 放棄'
          : 'Enter 儲存並新增下一個 · Esc 儲存 · Ctrl-c 放棄'}
      </span>
    </div>
  )

  const closeMenu = () =>
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (!active || active === document.body)
        gridRef.current?.focus({ preventScroll: true })
    })

  const several = months.length > 1
  const tickable = lines.filter(
    (l) => l.kind !== 'section' && l.kind !== 'label',
  )
  const allTicked =
    tickable.length > 0 && tickable.every((l) => ticked.has(l.id))
  const tickedLines = targetLines()
  const tickedCats =
    standard && ticked.size > 0 && canManage ? categoriesOf(tickedLines) : []

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          addLabel="新增類別"
          onAdd={() => {
            if (!leaveInsert()) return
            const section = lines.find((l) => l.kind === 'section')
            const line = current?.category ? current : section
            if (line) openDraft(line.category ? 'below' : 'child', line)
          }}
          onUndo={() => void undo()}
          onRedo={() => void redo()}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="行"
          actions={[
            { label: '複製', run: () => copyLines(tickedLines) },
            ...(envelopesOf(tickedLines).length > 0
              ? [
                  {
                    label: '清除分配',
                    run: () => clearAllocations(tickedLines),
                  },
                ]
              : []),
            ...(tickedCats.length > 0
              ? [
                  {
                    label: tickedCats.every((c) => c.archived)
                      ? '取消封存'
                      : '封存',
                    run: () => toggleArchive(tickedLines),
                  },
                  {
                    label: '刪除',
                    run: () => void cutCategories(tickedLines),
                    destructive: true,
                  },
                ]
              : []),
          ]}
          onUntick={() => setTicked(new Set())}
          savedAt={savedAt}
        />
      )}
      <div
        ref={gridRef}
        tabIndex={0}
        role="grid"
        aria-label={`${months.map((m) => monthLabel(m.month)).join('、')}預算`}
        aria-rowcount={lines.length}
        aria-multiselectable
        data-pane="budget"
        data-editor
        onKeyDown={
          mode === 'normal'
            ? standard
              ? standardKey
              : feed.onNormalKeyDown
            : mode === 'visual'
              ? feed.onVisualKeyDown
              : undefined
        }
        onCopy={(e) => {
          if (!standard || e.target !== e.currentTarget) return
          e.preventDefault()
          copyLines(targetLines(), e.clipboardData)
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
              style={{ scrollPaddingTop: headHeight }}
              onMouseDown={(e) => {
                // Standard mode: a click beside the lines saves what is typed.
                const t = e.target as HTMLElement
                if (
                  !standard ||
                  mode !== 'insert' ||
                  e.button !== 0 ||
                  t.closest('[data-line], [data-setting], [data-cell-editor]')
                )
                  return
                e.preventDefault()
                if (leaveInsert())
                  gridRef.current?.focus({ preventScroll: true })
              }}
            >
              <div className="sticky top-0 z-20 border-b border-rule bg-card text-xs text-muted-foreground">
                {several && (
                  <div
                    role="row"
                    className="grid border-b border-rule/50"
                    style={{ gridTemplateColumns: columns, height: ROW_HEIGHT }}
                  >
                    <span />
                    <span />
                    {months.map((m, i) => (
                      <span
                        key={m.month}
                        role="columnheader"
                        className={cn(
                          'flex items-center justify-center border-l border-rule px-2 text-sm',
                          i === at && col >= 0 && 'text-foreground',
                        )}
                        style={{ gridColumn: `span 3` }}
                      >
                        {monthLabel(m.month)}
                      </span>
                    ))}
                  </div>
                )}
                <div
                  role="row"
                  className="grid"
                  style={{ gridTemplateColumns: columns, height: ROW_HEIGHT }}
                >
                  {standard ? (
                    <span
                      role="columnheader"
                      className="flex items-center justify-center"
                    >
                      <Checkbox
                        aria-label="勾選全部"
                        checked={
                          allTicked
                            ? true
                            : ticked.size > 0
                              ? 'indeterminate'
                              : false
                        }
                        onMouseDown={(e) => {
                          e.preventDefault()
                          if (e.button !== 0) return
                          setTicked(
                            allTicked
                              ? new Set()
                              : new Set(tickable.map((l) => l.id)),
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
                  <span role="columnheader" className="flex items-center px-3">
                    類別
                  </span>

                  {months.map((m) => (
                    <MonthHeads key={m.month} short={several} />
                  ))}
                </div>
              </div>

              {lines.map((line, i) => {
                const editing = i === row && mode === 'insert' && !draft
                const empty =
                  line.kind === 'section' &&
                  lines.at(i + 1)?.section !== line.section &&
                  draftAt !== i + 1
                return (
                  <div key={line.id} className="contents">
                    {i === draftAt && draftRow}
                    <LineView
                      cells={months.map((m) => m.lines[i] ?? line)}
                      onActivity={
                        onOpenActivity && activityOf(line)
                          ? (m) => openActivity(line, months[m].month)
                          : undefined
                      }
                      index={i}
                      guides={guides[i]}
                      columns={columns}
                      active={i === row && !draft && !setting}
                      selected={
                        (!!range && i >= range.from && i <= range.to) ||
                        (standard && ticked.has(line.id))
                      }
                      col={col}
                      editing={editing ? target : null}
                      minorUnits={minorUnits}
                      standard={standard}
                      status={statuses.get(line.id) ?? null}
                      renamable={renamable(line)}
                      ticked={
                        standard &&
                        line.kind !== 'section' &&
                        line.kind !== 'label'
                          ? ticked.has(line.id)
                          : null
                      }
                      labels={
                        line.category && line.section === 'expense'
                          ? {
                              own: line.category.labels,
                              inherited: inheritedLabels(
                                categories,
                                line.id,
                              ).filter(
                                (l) => !line.category?.labels.includes(l),
                              ),
                            }
                          : null
                      }
                      fold={
                        hasSettings(line)
                          ? {
                              open: expanded.has(line.id),
                              onToggle: () => {
                                if (leaveInsert()) toggleDetails(line.id, false)
                              },
                            }
                          : null
                      }
                      onTick={(extend) => {
                        if (leaveInsert()) tickLine(i, extend)
                      }}
                      onPick={(column, p) => pickLine(i, column, p)}
                      onContext={(column) => contextLine(i, column)}
                      menu={
                        canManage &&
                        line.kind !== 'label' &&
                        !line.category?.isSystem ? (
                          <LineMenu
                            line={line}
                            onAction={(a) => act(a, i)}
                            onClose={closeMenu}
                          />
                        ) : null
                      }
                      editor={editor(
                        editing && target === 'rename'
                          ? `${line.path} 名稱`
                          : target === 'labels'
                            ? bulk
                              ? '選取的類別的標籤'
                              : `${line.path} 標籤`
                            : bulk
                              ? `選取的預算${monthLabel(month)}分配`
                              : `${line.path} ${monthLabel(month)}分配`,
                        editing && (target === 'rename' || target === 'labels')
                          ? undefined
                          : 'amount',
                      )}
                    />
                    {expanded.has(line.id) &&
                      settingLines(line).map((cells, j) => (
                        <SettingRow
                          key={cells.map((c) => c.key).join()}
                          line={line}
                          cells={cells}
                          guides={guidesBelow(guides, i)}
                          row={i}
                          at={j}
                          columns={columns}
                          standard={standard}
                          active={
                            i === row && !draft && settingAt?.line === j
                              ? settingAt.cell
                              : null
                          }
                          minorUnits={minorUnits}
                          inherited={inheritedLabels(
                            categories,
                            line.id,
                          ).filter((l) => !line.category?.labels.includes(l))}
                          editor={
                            i === row &&
                            settingAt?.line === j &&
                            mode === 'insert' &&
                            (target === 'labels' || target === 'base')
                              ? editor(
                                  `${line.path} ${setting?.label ?? ''}`,
                                  target === 'base' ? 'amount' : undefined,
                                )
                              : null
                          }
                          onPick={(key, p) => pickSetting(i, key, p)}
                        />
                      ))}
                    {empty && (
                      <p
                        className="flex items-center border-b border-rule/50 px-3 text-sm text-muted-foreground"
                        style={{ height: ROW_HEIGHT }}
                      >
                        還沒有{line.name}類別：
                        {standard
                          ? '按「新增類別」或在這一行按右鍵'
                          : '按 o 新增'}
                      </p>
                    )}
                  </div>
                )
              })}
              {draftAt === lines.length && draftRow}
            </div>
          </ContextMenuTrigger>
          {lineMenu()}
        </ContextMenu>
      </div>

      <KeyHelp
        standard={standard}
        extra={budgetStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={budgetKeys}
      />

      {/* The command line, under the buffer like Vim's. */}
      <div className="flex h-8 shrink-0 items-center font-mono text-sm">
        {mode === 'command' ? (
          <CommandLine
            value={command}
            onChange={setCommand}
            onKeyDown={feed.onTextKeyDown}
            commands={COMMANDS}
            prompt={`:${commandLines.current ? "'<,'>" : ''}`}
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
        ) : range ? (
          <span className="truncate text-muted-foreground">
            -- 選取 {range.to - range.from + 1} 行 --（
            {onName
              ? 'y d > < 作用在類別'
              : `y d c 作用在${monthLabel(month)}的分配`}
            ）
          </span>
        ) : setting ? (
          <span className="truncate text-muted-foreground">
            {settingHint(setting)}
          </span>
        ) : current?.kind === 'label' && current.depth > 0 ? (
          <span className="truncate text-muted-foreground">
            {labelText(current.name)}
          </span>
        ) : current && (targetText(current) || spokenText(current)) ? (
          <span className="truncate text-muted-foreground">
            {[targetText(current), spokenText(current)]
              .filter(Boolean)
              .join(' · ')}
          </span>
        ) : (
          <span className="truncate text-muted-foreground">
            {standard
              ? '點一下格子修改分配或名稱 · 點 ▸ 展開設定 · 右鍵看更多動作 · : 指令 · Ctrl-Z 復原 · 改完自動儲存'
              : 'jk 移動 · hl 換欄 · i 分配或改名 · za 設定 · V 選取 · yy dd p · :w 儲存 · ? 快捷鍵'}
          </span>
        )}
      </div>
    </div>
  )
}

/** The three column heads of one month. */
function MonthHeads({ short }: { short: boolean }) {
  return (
    <>
      <span
        role="columnheader"
        className="flex items-center justify-end border-l border-rule px-2"
      >
        {short ? '分配' : '本月分配'}
      </span>
      <span role="columnheader" className="flex items-center justify-end px-2">
        {short ? '花費' : '本月花費'}
      </span>
      <span role="columnheader" className="flex items-center justify-end px-3">
        餘額
      </span>
    </>
  )
}

function LineView({
  cells,
  onActivity,
  index,
  guides,
  columns,
  active,
  selected,
  col,
  editing,
  minorUnits,
  standard,
  status,
  renamable,
  ticked,
  onTick,
  onPick,
  onContext,
  menu,
  editor,
  labels,
  fold,
}: {
  /** The line in each month shown (same category, that month's numbers). */
  cells: Array<BudgetLine>
  /** Opens the transactions behind the 花費 of the month at that index. */
  onActivity?: (month: number) => void
  index: number
  /** The tree lines drawn before its name (`treeGuides`). */
  guides: Array<TreeGuide>
  columns: string
  active: boolean
  selected: boolean
  col: Column
  /** What is being typed in this line, if anything (in the cursor's column). */
  editing: Target | null
  minorUnits: number
  /** Standard mode: a click edits the name or an allocation (ADR-155). */
  standard: boolean
  /** Changes waiting for :w: marked + (new) or ~ (changed) in the gutter. */
  status: LineStatus | null
  renamable: boolean
  /** Standard mode's tick box: whether it is ticked; null for none. */
  ticked: boolean | null
  onTick: (extend: boolean) => void
  /** Clicked in a column. */
  onPick: (col: Column, p: Click) => void
  /** Right-clicked in a column. */
  onContext: (col: Column) => void
  menu: React.ReactNode
  editor: React.ReactNode
  /**
   * An expense category's labels (ADR-164): its own, and those it gets
   * from its parents; null for lines without labels.
   */
  labels: { own: Array<string>; inherited: Array<string> } | null
  /** The arrow that shows or hides the category's settings (ADR-165); null for none. */
  fold: { open: boolean; onToggle: () => void } | null
}) {
  /** A left click in `column`; other buttons are the menu's. */
  const pick = (
    e: React.MouseEvent,
    column: Column,
    cell: boolean,
    enter: boolean,
  ) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.button !== 0) return
    onPick(column, {
      cell,
      enter,
      extend: e.shiftKey,
      toggle: e.ctrlKey || e.metaKey,
      x: e.clientX,
      y: e.clientY,
    })
  }
  /** The cell editor takes its own clicks (for the caret). */
  const own = (node: React.ReactNode) => (
    <span
      data-cell-editor
      className="absolute inset-x-0 top-0 z-30"
      onMouseDown={(e) => e.stopPropagation()}
    >
      {node}
    </span>
  )
  const line = cells[0]
  const section = line.kind === 'section'
  const group = line.kind === 'group'
  const member = line.kind === 'member'
  const income = line.kind === 'income'
  const envelope = line.kind === 'envelope'
  const labelHead = line.kind === 'label' && line.depth === 0
  const c = line.category
  const shareable = !!c && line.hasChildren && line.section === 'expense'
  const incomeHead = section && line.section === 'income'
  const cursor = (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 border-2 border-kraft/40 group-focus:border-kraft"
    />
  )
  // Shown on the cursor's line and under the mouse only.
  const onHover = cn(
    'relative z-10 shrink-0 opacity-0 group-hover/line:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100',
    active && 'opacity-100',
  )
  return (
    <div
      role="row"
      data-line={index}
      aria-selected={selected || active}
      onMouseDown={(e) => pick(e, col, false, false)}
      // The menu's trigger is the scroll area: the event goes on up to it.
      onContextMenu={(e) => {
        const at = (e.target as HTMLElement).closest<HTMLElement>('[data-col]')
        onContext(at ? Number(at.dataset.col) : col)
      }}
      className={cn(
        'group/line relative grid border-b border-rule/50 text-sm leading-normal',
        active && 'bg-accent/50',
        (group || section || labelHead) && 'font-medium',
        (section || labelHead) && !active && 'bg-muted/40',
      )}
      style={{ gridTemplateColumns: columns, height: ROW_HEIGHT }}
    >
      {selected && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 border-l-2 border-kraft bg-kraft/15"
        />
      )}
      <span
        role="gridcell"
        className="relative z-10 flex items-center justify-center gap-1.5 font-mono text-xs text-kraft"
        title={
          status === 'new'
            ? '新的類別，還沒儲存'
            : status === 'changed'
              ? '有變更還沒儲存'
              : undefined
        }
      >
        {standard && ticked !== null && (
          <Checkbox
            aria-label={`勾選「${line.name}」`}
            checked={ticked}
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (e.button === 0) onTick(e.shiftKey)
            }}
            onClick={(e) => e.preventDefault()}
            onKeyDown={(e) => e.preventDefault()}
            tabIndex={-1}
          />
        )}
        {status === 'new' ? '+' : status === 'changed' ? '~' : null}
      </span>
      <span
        role="gridcell"
        className={cn(
          'relative flex min-w-0 items-center gap-2 px-3',
          (member || c?.isSystem) && 'text-muted-foreground',
          standard && renamable && 'cursor-text',
        )}
        style={{
          paddingLeft: `${0.75 + Math.max(0, line.depth - 1) * 1.25}rem`,
        }}
        data-col={NAME}
        onMouseDown={(e) => pick(e, NAME, true, e.detail >= 2)}
      >
        <TreeLines guides={guides} />
        {active && col < 0 && editing === null && cursor}
        {editing === 'rename' ? (
          own(editor)
        ) : (
          <>
            {fold ? (
              <button
                type="button"
                tabIndex={-1}
                aria-label={`${fold.open ? '收起' : '展開'}「${line.name}」的設定`}
                aria-expanded={fold.open}
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  fold.onToggle()
                }}
                className="-ml-1.5 shrink-0 text-muted-foreground hover:text-foreground"
              >
                {fold.open ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
              </button>
            ) : (
              line.depth > 0 && (
                <span aria-hidden className="-ml-1.5 size-3.5 shrink-0" />
              )
            )}
            <span className="truncate">{line.name}</span>
            {labels && labels.own.length + labels.inherited.length > 0 && (
              <span
                className="min-w-0 truncate text-xs font-normal text-muted-foreground"
                title={[
                  labels.own.length > 0 && `標籤：${labelsText(labels.own)}`,
                  labels.inherited.length > 0 &&
                    `從上層：${labelsText(labels.inherited)}`,
                ]
                  .filter(Boolean)
                  .join('\n')}
              >
                {labelsText([...labels.inherited, ...labels.own])}
              </span>
            )}
            {line.archived && (
              <span className="shrink-0 text-xs text-muted-foreground">
                已封存
              </span>
            )}
            {/* Only the shared case is marked; a parent budgeting separately
                reads as a group line with its subcategories' sums. */}
            {shareable && c.pooled && (
              <span className="shrink-0 text-xs font-normal text-muted-foreground">
                共用預算
              </span>
            )}
            {menu && <span className={cn('ml-auto', onHover)}>{menu}</span>}
          </>
        )}
      </span>
      {cells.map((cell, m) => (
        <MonthCells
          key={m}
          cell={cell}
          minorUnits={minorUnits}
          cursor={active && col === m && editing === null && envelope}
          cursorMark={cursor}
          editor={editing === 'allocate' && col === m ? own(editor) : null}
          kind={{ section, member, income, envelope, incomeHead, labelHead }}
          standard={standard}
          onPick={(e, onAllocation) =>
            pick(e, m, onAllocation, onAllocation && envelope && !e.shiftKey)
          }
          onActivity={onActivity && (() => onActivity(m))}
          column={m}
        />
      ))}
    </div>
  )
}

/**
 * A 花費 amount that opens its transactions when clicked (ADR-194), as
 * Actual Budget's: the click is the amount's, not the cell's, so the
 * cursor stays.
 */
function ActivityLink({
  onClick,
  children,
}: {
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      title="查看這個月的交易"
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onClick={(e) => {
        if (e.button === 0) onClick()
      }}
      className="cursor-pointer rounded-sm decoration-muted-foreground underline-offset-4 hover:underline"
    >
      {children}
    </button>
  )
}

/** One month's allocation, spending and balance of a line. */
function MonthCells({
  cell,
  minorUnits,
  cursor,
  cursorMark,
  editor,
  kind,
  standard,
  column,
  onPick,
  onActivity,
}: {
  cell: BudgetLine
  minorUnits: number
  cursor: boolean
  cursorMark: React.ReactNode
  editor: React.ReactNode
  kind: {
    section: boolean
    member: boolean
    income: boolean
    envelope: boolean
    incomeHead: boolean
    /** The 標籤 heading: no figures (labels overlap, ADR-164). */
    labelHead: boolean
  }
  standard: boolean
  /** A click in this month; `cell` on its allocation. */
  onPick: (e: React.MouseEvent, cell: boolean) => void
  /** The month's column, for the line's context menu. */
  column: Column
  /** Opens the transactions behind the 花費 (a click on it, ADR-194). */
  onActivity?: () => void
}) {
  const { member, income, envelope, incomeHead, labelHead } = kind
  // Spending is ink, not red: red is for an envelope that is overspent.
  const spentTone = cn(
    income && cell.activity > 0 && 'text-positive',
    !income && cell.activity < 0 && 'text-foreground',
  )
  if (labelHead)
    return (
      <>
        <span
          role="gridcell"
          className="border-l border-rule/60"
          onMouseDown={(e) => onPick(e, false)}
          data-col={column}
        />
        <span
          role="gridcell"
          className="col-span-2 flex items-center justify-end px-3 text-xs font-normal text-muted-foreground"
          onMouseDown={(e) => onPick(e, false)}
          data-col={column}
        >
          {column === 0 && '會重疊，不加總'}
        </span>
      </>
    )
  return (
    <>
      <span
        role="gridcell"
        className={cn(
          'relative flex items-center justify-end border-l border-rule/60 px-2',
          standard && envelope && 'cursor-text',
        )}
        onMouseDown={(e) => onPick(e, true)}
        data-col={column}
      >
        {cursor && cursorMark}
        {editor ? (
          editor
        ) : member || income || incomeHead ? null : (
          <span
            className="flex items-center gap-1.5"
            title={
              cell.target
                ? `目標 ${formatAmount(cell.target.total, minorUnits)}${
                    cell.target.overspent > 0
                      ? `（含補回超支 ${formatAmount(cell.target.overspent, minorUnits)}）`
                      : ''
                  }`
                : undefined
            }
          >
            {offTarget(cell) && (
              <span
                aria-label="和目標不同"
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  cell.allocated < (cell.target?.total ?? 0)
                    ? 'bg-kraft'
                    : 'bg-muted-foreground',
                )}
              />
            )}
            <Amount
              value={cell.allocated}
              minorUnits={minorUnits}
              className={cn(cell.allocated === 0 && 'text-muted-foreground')}
            />
          </span>
        )}
      </span>
      <span
        role="gridcell"
        className={cn(
          'flex items-center justify-end px-2',
          member && 'text-muted-foreground',
        )}
        onMouseDown={(e) => onPick(e, false)}
        data-col={column}
      >
        {incomeHead ? (
          <span className="text-xs font-normal text-muted-foreground">
            收入
          </span>
        ) : (
          // A subcategory with nothing spent stays quiet.
          !((member || income) && cell.activity === 0) &&
          (onActivity && cell.activity !== 0 ? (
            <ActivityLink onClick={onActivity}>
              <Amount
                value={cell.activity}
                minorUnits={minorUnits}
                className={spentTone}
              />
            </ActivityLink>
          ) : (
            <Amount
              value={cell.activity}
              minorUnits={minorUnits}
              className={cn(
                spentTone,
                cell.activity === 0 && 'text-muted-foreground',
              )}
            />
          ))
        )}
      </span>
      <span
        role="gridcell"
        className="flex items-center justify-end px-3"
        onMouseDown={(e) => onPick(e, false)}
        data-col={column}
      >
        {incomeHead ? (
          onActivity && cell.activity !== 0 ? (
            <ActivityLink onClick={onActivity}>
              <Amount
                value={cell.activity}
                minorUnits={minorUnits}
                className="font-normal text-positive"
              />
            </ActivityLink>
          ) : (
            <Amount
              value={cell.activity}
              minorUnits={minorUnits}
              className="font-normal text-positive"
            />
          )
        ) : (
          !member &&
          !income && (
            <span
              className="flex items-center gap-1.5"
              title={
                cell.spoken
                  ? `可動用 ${formatAmount(available(cell), minorUnits)}：排程預留 ${formatAmount(cell.spoken.schedules, minorUnits)}、目標已存 ${formatAmount(cell.spoken.goals, minorUnits)}`
                  : undefined
              }
            >
              {cell.spoken && (
                <LockIcon
                  aria-label="有為排程或目標保留的錢"
                  className={cn(
                    'size-3 shrink-0',
                    available(cell) < 0
                      ? 'text-kraft-ink'
                      : 'text-muted-foreground',
                  )}
                />
              )}
              {envelope ? (
                <EnvelopeBalance line={cell} minorUnits={minorUnits} />
              ) : (
                // A group's sum can hide an overspent envelope: only its
                // envelopes are coloured, a negative sum stays red.
                <Amount
                  value={cell.balance}
                  minorUnits={minorUnits}
                  className={cn(cell.balance === 0 && 'text-muted-foreground')}
                />
              )}
            </span>
          )
        )}
      </span>
    </>
  )
}

/**
 * The tree lines before a name: each stroke under the arrow of the line at
 * its depth (the arrow's middle is 0.8125rem in, 1.25rem a level), a branch
 * reaching to just before this line's own arrow.
 */
function TreeLines({ guides }: { guides: Array<TreeGuide> }) {
  return guides.map((g) => {
    const left = `${0.8125 + (g.depth - 1) * 1.25}rem`
    const branch = g.kind === 'tee' || g.kind === 'end'
    return (
      <Fragment key={`${g.kind}${g.depth}`}>
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute w-px bg-muted-foreground/40',
            g.kind === 'start' ? 'top-[calc(50%+0.5rem)]' : 'top-0',
            g.kind === 'end' ? 'bottom-1/2' : '-bottom-px',
          )}
          style={{ left }}
        />
        {branch && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 h-px w-[0.6875rem] bg-muted-foreground/40"
            style={{ left }}
          />
        )}
      </Fragment>
    )
  })
}

/** The mouse's way to the same changes the keys make. */
function LineMenu({
  line,
  onAction,
  onClose,
}: {
  line: BudgetLine
  onAction: (action: LineAction) => void
  onClose: () => void
}) {
  const c = line.category
  const item = (action: LineAction, label: string, keys?: string) => (
    <DropdownMenuItem onSelect={() => onAction(action)}>
      {label}
      {keys && <DropdownMenuShortcut>{keys}</DropdownMenuShortcut>}
    </DropdownMenuItem>
  )
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${line.name} 的動作`}
          className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <EllipsisIcon className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52 font-normal"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          onClose()
        }}
      >
        {!c ? (
          item('child', `新增${line.name}類別`, 'A')
        ) : (
          <>
            {item('below', '在下面新增類別', 'o')}
            {line.depth < 3 && item('child', '新增子類別', 'A')}
            {item('rename', '改名', 'i')}
            {c.kind === 'expense' && item('labels', '編輯標籤', 'zo')}
            {line.kind === 'envelope' && item('base', '設定每月基本額', 'zo')}
            <DropdownMenuSeparator />
            {item('up', '上移', 'K')}
            {item('down', '下移', 'J')}
            {item('indent', '放進上面的類別', '>>')}
            {c.parentId && item('outdent', '移出一層', '<<')}
            {c.kind === 'expense' && line.hasChildren && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuCheckboxItem
                  checked={c.pooled}
                  onCheckedChange={() => onAction('share')}
                >
                  子類別共用預算
                </DropdownMenuCheckboxItem>
              </>
            )}
            <DropdownMenuSeparator />
            {item('archive', c.archived ? '取消封存' : '封存')}
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => onAction('delete')}
            >
              刪除
              <DropdownMenuShortcut>dd</DropdownMenuShortcut>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A label in the picker, with a button to take it off. */
function LabelChip({
  label,
  onRemove,
}: {
  label: string
  onRemove: () => void
}) {
  return (
    <span className="flex h-6 shrink-0 items-center gap-1 rounded-sm bg-muted px-1.5 text-sm text-foreground">
      {label}
      <button
        type="button"
        tabIndex={-1}
        aria-label={`移除 ${label}`}
        className="text-muted-foreground hover:text-destructive"
        onMouseDown={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onRemove()
        }}
      >
        <XIcon className="size-3" />
      </button>
    </span>
  )
}

/**
 * The width of a setting's label, and of a setting with its value: the
 * labels get more room, for their chips while they are picked.
 */
const SETTING_LABEL = '6.5rem'
const SETTING_WIDTH: Record<CategorySettingKey, string> = {
  labels: '32rem',
  base: '16rem',
  pooled: 'auto',
  archived: 'auto',
}

/**
 * A line of a category's settings under its line (ADR-165): up to two,
 * each its label then its value, as a loan's terms are laid out (ADR-110).
 */
function SettingRow({
  line,
  cells,
  guides,
  row,
  at,
  columns,
  standard,
  active,
  minorUnits,
  inherited,
  editor,
  onPick,
}: {
  line: BudgetLine
  cells: Array<CategorySetting>
  /** The tree lines passing through (`guidesBelow`). */
  guides: Array<TreeGuide>
  /** The line's index and this line of settings', for scrolling to it. */
  row: number
  at: number
  columns: string
  standard: boolean
  /** The cell the cursor is on, or null when it is not on this line. */
  active: number | null
  minorUnits: number
  /** Labels the category gets from its parents, shown before its own. */
  inherited: Array<string>
  /** The cell editor, while the cursor's setting is edited. */
  editor: React.ReactNode
  onPick: (key: CategorySettingKey, p: Click) => void
}) {
  const own = line.category?.labels ?? []
  const pick = (
    e: React.MouseEvent,
    key: CategorySettingKey,
    cell: boolean,
  ) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.button !== 0) return
    onPick(key, {
      cell,
      enter: e.detail >= 2,
      extend: e.shiftKey,
      toggle: e.ctrlKey || e.metaKey,
      x: e.clientX,
      y: e.clientY,
    })
  }
  const valueOf = (s: CategorySetting): React.ReactNode => {
    if (s.toggle)
      return (
        <Checkbox
          aria-label={s.label}
          checked={settingOn(line, s.key)}
          onClick={(e) => e.preventDefault()}
          onKeyDown={(e) => e.preventDefault()}
          tabIndex={-1}
        />
      )
    if (s.key === 'base') {
      const text = baseText(line, minorUnits)
      return text ? (
        <span className="amount">{text}</span>
      ) : (
        <span className="text-muted-foreground/60">沒有</span>
      )
    }
    if (own.length + inherited.length === 0)
      return <span className="text-muted-foreground/60">沒有標籤</span>
    return (
      <span
        className="truncate"
        title={
          inherited.length > 0 ? `從上層：${labelsText(inherited)}` : undefined
        }
      >
        {inherited.length > 0 && (
          <span className="text-muted-foreground">
            {labelsText(inherited)}
            {own.length > 0 && '・'}
          </span>
        )}
        {labelsText(own)}
      </span>
    )
  }
  return (
    <div
      role="row"
      data-setting={`${row}:${at}`}
      aria-selected={active !== null}
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      className={cn(
        'relative grid border-b border-rule/30 text-sm leading-normal',
        active !== null && 'bg-accent/50',
      )}
      style={{ gridTemplateColumns: columns, height: ROW_HEIGHT }}
    >
      <span />
      <div
        className="relative flex min-w-0 items-stretch"
        style={{
          gridColumn: '2 / -1',
          paddingLeft: `${0.75 + line.depth * 1.25}rem`,
        }}
      >
        <TreeLines guides={guides} />
        <span
          aria-hidden
          className="absolute inset-y-0 border-l-2 border-kraft/60"
          style={{ left: `${0.25 + line.depth * 1.25}rem` }}
        />
        {cells.map((s, c) =>
          s.toggle ? (
            // A yes or no: the box right by its name, as a labelled checkbox.
            <span
              key={s.key}
              role="gridcell"
              className="relative mr-4 flex shrink-0 cursor-pointer items-center gap-2 px-2"
              onMouseDown={(e) => pick(e, s.key, true)}
            >
              {active === c && (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-0 border-2 border-kraft/40 group-focus:border-kraft"
                />
              )}
              {valueOf(s)}
              <span className="text-xs text-muted-foreground">{s.label}</span>
            </span>
          ) : (
            <span
              key={s.key}
              role="gridcell"
              className="flex min-w-0 shrink-0 items-center"
              style={{ width: SETTING_WIDTH[s.key] }}
              onMouseDown={(e) => pick(e, s.key, false)}
            >
              <span
                className="shrink-0 truncate pr-2 text-xs text-muted-foreground"
                style={{ width: SETTING_LABEL }}
              >
                {s.label}
              </span>
              <span
                className={cn(
                  'relative flex h-full min-w-0 flex-1 items-center px-2',
                  standard && 'cursor-text',
                )}
                onMouseDown={(e) => pick(e, s.key, true)}
              >
                {active === c && !editor && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-0 border-2 border-kraft/40 group-focus:border-kraft"
                  />
                )}
                {active === c && editor ? (
                  <span
                    data-cell-editor
                    className="absolute inset-x-0 top-0 z-30"
                    onMouseDown={(e) => e.stopPropagation()}
                  >
                    {editor}
                  </span>
                ) : (
                  valueOf(s)
                )}
              </span>
            </span>
          ),
        )}
      </div>
    </div>
  )
}
