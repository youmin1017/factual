import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CommandLine } from '#/components/command-line'
import { ConfirmDialog } from '#/components/dialogs'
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
import { api } from '#/lib/api'
import { errorCodeMessage } from '#/lib/apiError'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import {
  draftRows,
  dropScope,
  isSetting,
  kindLabels,
  lockedReason,
  moveRows,
  newFromTemplate,
  newProviderRow,
  problemField,
  providerCellText,
  providerColumns,
  providerLabels,
  providerPatch,
  providerProblemMessages,
  providerRows,
  providerStatus,
  scopeLocked,
  scopeOptions,
  settingKeys,
  settingLabel,
  settingPatch,
  settingPlaceholder,
  settingText,
  startScopes,
  templateOf,
  templates,
  toBatch,
  validateProvider,
} from '#/lib/oidc-providers'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import { rankCell } from '#/lib/register'
import { plainWords, rebaseLines } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { BrandIcon, useIconSlugs } from '../brand-icon'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, providerKeys, providerStandard } from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import type { Key, Keymap } from '#/lib/keymap'
import type {
  Provider,
  ProviderColumn,
  ProviderProblem,
  ProviderRow,
  ProviderStatus,
  SettingKey,
} from '#/lib/oidc-providers'
import type { Suggestion } from '../register/cell-editor'

// The identity providers page (ADR-126): a grid edited as the accounts page
// is (ADR-108), whose line order is the order of the login buttons; saved
// with :w through the batch endpoint, drafts kept locally without secrets
// (ADR-043). A new line starts from a template (ADR-125); the address,
// secret, scopes and remark are lines under the provider's line (ADR-110),
// scopes picked as chips (ADR-120). Standard mode (ADR-155) edits the same
// buffer with clicks and ordinary keys, and saves each change as it is made.

const ROW_HEIGHT = 32
const GUTTER = 28
/** Standard mode's gutter: a tick box beside the marker (ADR-155). */
const STANDARD_GUTTER = 52
const widths: Record<ProviderColumn, number> = {
  kind: 112,
  name: 200,
  code: 140,
  icon: 180,
  enabled: 56,
  trust: 88,
}
// The icon column takes the room left, keeping 名稱, 類型 and ID together.
const stretch: Partial<Record<ProviderColumn, number>> = { icon: 1 }

interface Layout {
  lefts: Record<ProviderColumn, number>
  widths: Record<ProviderColumn, number>
  template: string
  width: number
}

function layoutOf(room: number, gutter: number): Layout {
  const least = providerColumns.reduce((sum, c) => sum + widths[c], gutter)
  const extra = Math.max(0, room - least)
  const lefts = {} as Record<ProviderColumn, number>
  const sized = {} as Record<ProviderColumn, number>
  let x = gutter
  for (const c of providerColumns) {
    sized[c] = widths[c] + Math.floor(extra * (stretch[c] ?? 0))
    lefts[c] = x
    x += sized[c]
  }
  return {
    lefts,
    widths: sized,
    template: `${gutter}px ${providerColumns.map((c) => `${sized[c]}px`).join(' ')}`,
    width: x,
  }
}

/** Where a setting's label and value sit on its line, past the gutter. */
const SETTING_INDENT = 24
const SETTING_LABEL = 120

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
type LineState = ProviderStatus | 'moved'

const DRAFT_KEY = 'factual:oidc-providers'
const DRAFT_VERSION = 1

interface Draft {
  version: number
  rows: Array<ProviderRow>
}

function readDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Draft>
    return parsed.version === DRAFT_VERSION && Array.isArray(parsed.rows)
      ? (parsed as Draft)
      : null
  } catch {
    return null
  }
}

function writeDraft(rows: Array<ProviderRow> | null): void {
  try {
    if (!rows) localStorage.removeItem(DRAFT_KEY)
    else
      localStorage.setItem(
        DRAFT_KEY,
        // Secrets never go to localStorage.
        JSON.stringify({
          version: DRAFT_VERSION,
          rows: draftRows(rows),
        } satisfies Draft),
      )
  } catch {
    // Drafts are a convenience (ADR-043).
  }
}

/** The saved lines with a draft's changes and order on top. */
function initialRows(
  providers: Array<Provider>,
  draft: Draft | null,
): Array<ProviderRow> {
  const saved = providerRows(providers)
  if (!draft) return saved
  const fresh = new Map(saved.map((r) => [r.id, r]))
  const out: Array<ProviderRow> = []
  for (const d of draft.rows) {
    const now = fresh.get(d.id)
    // A new line is laid over its saved self once it has one (standard
    // mode saves as it goes, ADR-155, and it may have changed meanwhile).
    if (!now) {
      if (!d.base) out.push(d)
      continue
    }
    out.push({ ...d, base: now.base })
    fresh.delete(d.id)
  }
  return [...out, ...fresh.values()]
}

interface Props {
  providers: Array<Provider>
  keymap: Keymap
  /** Fetches the providers again (after :w). */
  reload: () => Promise<Array<Provider>>
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(providerKeys)

export function ProviderGrid({ providers, keymap, reload }: Props) {
  const iconSlugs = useIconSlugs()
  const [room, setRoom] = useState(0)
  /**
   * Standard mode (ADR-155): a click edits, lines are ticked, a context
   * menu acts on them, and each change is saved as it is made.
   */
  const standard = useStandardMode()
  const gutter = standard ? STANDARD_GUTTER : GUTTER
  const layout = layoutOf(room, gutter)
  const columns = providerColumns
  const [loaded, setLoaded] = useState(providers)
  const [rows, setRows] = useState<Array<ProviderRow>>(() =>
    initialRows(providers, readDraft()),
  )
  const [cursor, setCursor] = useState({ row: 0, col: 0 })
  /** The cursor on a setting under the cursor's line (its index), or null. */
  const [sub, setSub] = useState<number | null>(null)
  /** Whether insert mode edits a setting (not a cell of the line). */
  const [subEdit, setSubEdit] = useState(false)
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(() =>
    readDraft()
      ? {
          text: '已還原上次未儲存的變更（輸入過的 Client Secret 不會保留，要再輸入一次）',
          tone: 'info',
        }
      : null,
  )
  const [problems, setProblems] = useState<Map<string, ProviderProblem>>(
    new Map(),
  )
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [help, setHelp] = useState(false)
  /** Lines whose settings are shown under them. */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  /** The scopes picker, while a line's Scopes are edited. */
  const [picker, setPicker] = useState<Array<string> | null>(null)
  /** The ticked lines, by id (standard mode). */
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  /** Where a click opened the cell editor, for its caret. */
  const [caretPoint, setCaretPoint] = useState<{
    x: number
    y: number
  } | null>(null)
  /** Standard mode: when the changes were last saved by themselves. */
  const [savedAt, setSavedAt] = useState<number | null>(null)
  /** Saved lines standard mode asks before deleting (their accounts go too). */
  const [confirming, setConfirming] = useState<Array<string> | null>(null)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLElement>(null)
  const history = useRef<{
    undo: Array<Array<ProviderRow>>
    redo: Array<Array<ProviderRow>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const opened = useRef<{ id: string; from: typeof cursor } | null>(null)
  /** The lines a command typed from visual mode, or on ticked lines, acts on. */
  const commandIds = useRef<Array<string> | null>(null)
  /** The line a Shift-click ticks from. */
  const tickFrom = useRef(0)
  /** The changes the last automatic save tried, not tried again unchanged. */
  const tried = useRef('')
  /** The rows as they are now, for a save that ends later. */
  const latest = useRef(rows)

  const was = new Map(providerRows(loaded).map((r, i) => [r.id, i]))
  const kept = new Map(rows.filter((r) => !r.deleted).map((r, i) => [r.id, i]))
  const states: Array<LineState> = rows.map((r) => {
    const s = providerStatus(r)
    return s === 'clean' && kept.get(r.id) !== was.get(r.id) ? 'moved' : s
  })
  const dirty = states.filter((s) => s !== 'clean').length
  const current = rows.at(cursor.row)
  const column = columns[cursor.col]
  const setting: SettingKey | null =
    sub !== null && current && expanded.has(current.id)
      ? settingKeys[sub]
      : null
  const selection: Range | null =
    mode === 'visual'
      ? {
          from: clamp(Math.min(anchor, cursor.row)),
          to: clamp(Math.max(anchor, cursor.row)),
        }
      : null
  const scroll = useGridScroll(scrollRef, {
    line: cursor.row,
    target: setting
      ? `[data-line="${cursor.row}"] ~ [data-sub="${sub}"]`
      : undefined,
  })

  useEffect(() => {
    setEditorStatus({ mode, dirty, standard })
  }, [mode, dirty, standard])
  useEffect(() => () => setEditorStatus(null), [])
  useEffect(() => {
    writeDraft(dirty > 0 ? rows : null)
  }, [rows, dirty])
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
  // order included, is saved as soon as no cell is being typed in (the line
  // being typed in waits, its settings too, so a new provider is not sent
  // half filled). The same changes are not tried twice.
  useEffect(() => {
    if (!standard || saving || mode === 'command' || confirming) return
    // A new provider being set up (the cursor on its settings lines, which
    // are filled one after another) waits until it is complete, not past.
    const settingUp =
      sub !== null &&
      current !== undefined &&
      !current.base &&
      validateProvider(current, rows) !== null
    const except = mode === 'insert' || settingUp ? (current?.id ?? null) : null
    const waiting = rows.filter(
      (r, i) => states[i] !== 'clean' && r.id !== except,
    )
    if (waiting.length === 0) return
    const signature = JSON.stringify([waiting, rows.map((r) => r.id), except])
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // ---------- buffer changes

  function change(next: Array<ProviderRow>) {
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

  /** Replaces a line (by id); false when nothing changed. */
  function putRow(row: ProviderRow): boolean {
    const i = rows.findIndex((r) => r.id === row.id)
    if (i < 0 || JSON.stringify(rows[i]) === JSON.stringify(row)) return false
    change(rows.with(i, row))
    clearProblems([row.id])
    return true
  }

  function patchRows(
    ids: Array<string>,
    patchOf: (row: ProviderRow) => Partial<ProviderRow> | null,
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

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(rows)
    // Standard mode saved as it went: the step is laid over what is saved.
    const back = standard ? rebaseLines(prev, rows) : prev
    if (standard) say('已復原')
    setRows(back)
    setSub(null)
    setCursor((c) => ({ ...c, row: clamp(c.row, back.length) }))
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(rows)
    const forth = standard ? rebaseLines(next, rows) : next
    if (standard) say('已重做')
    setRows(forth)
    setSub(null)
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
    setSub(null)
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, columns.length - 1)),
    })
  }

  /** The ids of the lines in `range`. */
  function idsIn({ from, to }: Range): Array<string> {
    return rows.slice(from, to + 1).map((r) => r.id)
  }

  /** The lines of `ids`, in the grid's order. */
  function linesOf(ids: Array<string>): Array<ProviderRow> {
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

  /** Why a cell or setting cannot be edited, in the mode's words. */
  function locked(
    row: ProviderRow,
    col: ProviderColumn | SettingKey,
  ): string | null {
    if (standard && row.deleted) return '這一列已刪除，按 Ctrl-Z 復原'
    return lockedReason(row, col)
  }

  // ---------- line commands

  /** `o` / `O`: a new line, its 類型 cell open on the templates. */
  function openRow(at: number) {
    const row = newProviderRow(crypto.randomUUID())
    const index = Math.max(0, Math.min(at, rows.length))
    change(rows.toSpliced(index, 0, row))
    opened.current = { id: row.id, from: cursor }
    setSub(null)
    setCursor({ row: index, col: columns.indexOf('kind') })
    setEdit('')
    setPick(0)
    setNavigated(false)
    setSubEdit(false)
    setCaretPoint(null)
    setMode('insert')
    say('選一個範本：Google、GitHub、Discord，或自架的 OIDC 服務（打字找）')
  }

  /**
   * A new line filled from a template (the menu's 新增), its settings open
   * with the Client ID being typed, the one thing a template cannot fill.
   */
  function addFromTemplate(template: string, at: number) {
    const row = newFromTemplate(crypto.randomUUID(), template)
    const index = Math.max(0, Math.min(at, rows.length))
    change(rows.toSpliced(index, 0, row))
    opened.current = null
    setExpanded(new Set(expanded).add(row.id))
    setCursor({ row: index, col: columns.indexOf('kind') })
    setCaretPoint(null)
    startSettingEdit(row, 0)
    const t = templateOf(template)
    if (t) say(t.help)
  }

  /**
   * Esc on a new line left empty takes it away again; `force` (standard
   * mode's Esc) also when a template was being looked for.
   */
  function dropOpened(force = false): boolean {
    const o = opened.current
    opened.current = null
    if (!o || !current || current.id !== o.id) return false
    if ((!force && edit.trim() !== '') || current.base || current.template)
      return false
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
   * Saved lines are marked deleted until :w; new ones go. Again on marked
   * lines takes the mark off. Standard mode, which saves at once, asks
   * first when a saved provider is among them (`confirmed` once it did):
   * the accounts linked to it go too. False when nothing was done.
   */
  function deleteLines(ids: Array<string>, confirmed = false): boolean {
    const targets = linesOf(ids)
    if (targets.length === 0) return false
    const gone = new Set(targets.map((t) => t.id))
    if (targets.every((t) => t.deleted)) {
      change(rows.map((r) => (gone.has(r.id) ? { ...r, deleted: false } : r)))
      say(`已取消 ${gone.size} 個的刪除標記`)
      return true
    }
    if (standard && !confirmed && targets.some((t) => t.base && !t.deleted)) {
      setConfirming(targets.map((t) => t.id))
      return false
    }
    setTicked(new Set())
    const first = rows.findIndex((r) => gone.has(r.id))
    const next = rows.flatMap((r) =>
      !gone.has(r.id) ? [r] : r.base ? [{ ...r, deleted: true }] : [],
    )
    change(next)
    setSub(null)
    setCursor((c) => ({ ...c, row: clamp(first, next.length) }))
    const saved = targets.filter((t) => t.base).length
    tell(
      saved > 0
        ? `已標記刪除 ${saved} 個（:w 才刪除，連結它的帳號也一起解除，不能復原）；只是暫停的話用 x 停用，u 可以復原`
        : `已移除 ${targets.length} 個未儲存的登入方式，u 可以復原`,
      saved > 0
        ? `已刪除 ${saved} 個登入方式，連結它的帳號也一起解除`
        : `已移除 ${targets.length} 個未儲存的登入方式，Ctrl-Z 可以復原`,
    )
    return true
  }

  /** `dd`: deletes the lines of the range. */
  function deleteRange(range: Range) {
    deleteLines(idsIn(range))
  }

  /** `x`: enable or disable the lines. */
  function toggleEnabled(ids: Array<string>) {
    const targets = linesOf(ids).filter((r) => !r.deleted)
    if (targets.length === 0) return
    const enabled = !targets.every((t) => t.enabled)
    const n = patchRows(
      targets.map((t) => t.id),
      () => ({ enabled }),
    )
    if (n > 0)
      say(
        enabled
          ? `已啟用 ${n} 個：會出現在登入頁（:w 儲存）`
          : `已停用 ${n} 個：登入頁不再出現，已連結的帳號也暫時不能用它登入（:w 儲存）`,
      )
  }

  /** `i` on 信任 email: whether a verified email on the approved list registers (ADR-133). */
  function toggleTrust(row: ProviderRow) {
    patchRows([row.id], () => ({ trustEmail: !row.trustEmail }))
    say(
      row.trustEmail
        ? `不再信任 ${row.name || '這個登入方式'} 的 email（:w 儲存）`
        : `信任 ${row.name || '這個登入方式'} 驗證過的 email：在使用者頁預先核准的 email 用它登入就會建立帳號；只在對方不能隨意填 email 時打開（:w 儲存）`,
    )
  }

  /**
   * Alt-j / Alt-k, :m, and standard mode's Alt-↑/↓ and 上移/下移: moves
   * the lines together among those kept; `to` says where the first goes.
   */
  function moveLines(
    ids: Array<string>,
    to: (from: number, kept: number) => number,
  ) {
    const moved = moveRows(rows, ids, to)
    if (moved === null) return
    if (typeof moved === 'string')
      return tell(moved, '刪除的不能搬：先按 Ctrl-Z 復原', 'error')
    const from = rows.findIndex((r) => ids.includes(r.id))
    const shift = moved.at - from
    change(moved.rows)
    setSub(null)
    const at = moved.rows.findIndex((r) => r.id === current?.id)
    if (at >= 0) setCursor((c) => ({ ...c, row: at }))
    if (mode === 'visual') setAnchor((a) => a + shift)
    tell(
      `已搬到第 ${moved.at + 1} 個（:w 儲存登入按鈕的順序）`,
      `已搬到第 ${moved.at + 1} 個`,
    )
  }

  /**
   * `za` (and the arrow): shows or hides a line's settings under it; `zo`
   * opens them with the cursor on the first, `zc` closes them.
   */
  function toggleSettings(id: string, enter: boolean, open?: boolean) {
    const next = new Set(expanded)
    const show = open ?? !next.has(id)
    if (show) next.add(id)
    else next.delete(id)
    setExpanded(next)
    setSub(show && enter ? 0 : null)
  }

  /** Moves down `n` lines, through the settings of open lines; the line it ends on. */
  function down(n: number): number {
    let r = cursor.row
    let at = sub
    for (let i = 0; i < n; i++) {
      const open = rows[r] && expanded.has(rows[r].id)
      if (at === null) {
        if (open) at = 0
        else if (r < rows.length - 1) r++
      } else if (at < settingKeys.length - 1) at++
      else if (r < rows.length - 1) {
        r++
        at = null
      }
    }
    setCursor((c) => ({ ...c, row: r }))
    setSub(at)
    return r
  }

  /** Moves up `n` lines, through the settings of open lines; the line it ends on. */
  function up(n: number): number {
    let r = cursor.row
    let at = sub
    for (let i = 0; i < n; i++) {
      if (at === null) {
        if (r === 0) break
        r--
        at = expanded.has(rows[r].id) ? settingKeys.length - 1 : null
      } else if (at > 0) at--
      else at = null
    }
    setCursor((c) => ({ ...c, row: r }))
    setSub(at)
    return r
  }

  // ---------- cells

  function startInsertAt(index: number, colIndex: number, clear = false) {
    const row = rows.at(index)
    const col = columns[colIndex]
    if (!row)
      return tell(
        '還沒有登入方式，按 o 新增',
        '還沒有登入方式：按「新增登入方式」',
      )
    const reason = locked(row, col)
    if (reason) return say(reason, 'error')
    if (col === 'enabled') return toggleEnabled([row.id])
    if (col === 'trust') return toggleTrust(row)
    setSub(null)
    setSubEdit(false)
    setEdit(clear || col === 'kind' ? '' : providerCellText(row, col))
    setPick(0)
    setNavigated(false)
    setMode('insert')
  }

  function suggestions(): Array<Suggestion> {
    if (mode !== 'insert' || !current) return []
    if (picker) {
      return scopeOptions(current.kind, picker, edit)
    }
    if (subEdit) return []
    if (column === 'kind')
      return rankCell(
        templates.map((t) => ({
          value: t.label,
          label: t.label,
          hint: kindLabels[t.kind],
          icon: <BrandIcon slug={t.icon} className="size-3.5" />,
        })),
        edit,
        null,
        (o) => o.value,
        templates.length,
      )
    if (column === 'icon')
      return rankCell(
        [...(iconSlugs ?? [])],
        edit,
        current.icon || null,
        (s) => s,
      ).map((s) => ({
        value: s,
        label: s,
        icon: <BrandIcon slug={s} className="size-3.5" />,
      }))
    return []
  }

  function chosenText(): string {
    const options = suggestions()
    if (options.length === 0) return edit
    const highlighted = options[Math.min(pick, options.length - 1)].value
    if (navigated) return highlighted
    // An empty icon is no icon; an empty kind keeps the template picked
    // (or takes the first).
    if (column === 'icon' && edit.trim() === '') return ''
    if (column === 'kind' && edit.trim() === '' && current?.template)
      return templateOf(current.template)?.label ?? highlighted
    return options.some((o) => o.value === edit.trim()) ? edit : highlighted
  }

  function takenIndex(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    return options.findIndex((o) => o.value === chosenText())
  }

  /** Writes the cell; the line as it then is, or null when refused. */
  function commitCell(text: string): ProviderRow | null {
    if (!current) return null
    const next = providerPatch(current, column, text, iconSlugs)
    if (typeof next === 'string') {
      say(next, 'error')
      return null
    }
    opened.current = null
    // A template picked on a new line shows its settings and what to do.
    if (column === 'kind' && next.template !== current.template) {
      setExpanded(new Set(expanded).add(next.id))
      const t = templateOf(next.template)
      if (t) say(t.help)
    } else setMessage(null)
    putRow(next)
    return next
  }

  /** Leaves insert mode; a missing Client ID is found at :w, as any problem is. */
  function leaveInsert() {
    setSubEdit(false)
    setPicker(null)
    setEdit('')
    setMode('normal')
  }

  /**
   * Tab: on to the next cell that can be edited; past the line's last, a
   * new line goes on to its settings. False when what was typed cannot be
   * kept.
   */
  function finishCell(move: 'stay' | 'next' | 'prev'): boolean {
    const row = commitCell(chosenText())
    if (!row) return false
    setCaretPoint(null)
    if (move === 'stay') {
      leaveInsert()
      return true
    }
    let col = cursor.col
    for (;;) {
      col += move === 'next' ? 1 : -1
      if (col < 0) {
        leaveInsert()
        return true
      }
      if (col >= columns.length) {
        if (!row.base && move === 'next') {
          setExpanded(new Set(expanded).add(row.id))
          startSettingEdit(row, 0)
          return true
        }
        leaveInsert()
        return true
      }
      const c = columns[col]
      if (c !== 'enabled' && c !== 'trust' && !lockedReason(row, c)) break
    }
    setCursor((c) => ({ ...c, col }))
    setEdit(columns[col] === 'kind' ? '' : providerCellText(row, columns[col]))
    setPick(0)
    setNavigated(false)
    return true
  }

  /**
   * Standard mode: a template taken on a new line goes on to its settings,
   * the Client ID typed first, as the template cannot fill it.
   */
  function afterTemplate(row: ProviderRow) {
    setExpanded(new Set(expanded).add(row.id))
    setCaretPoint(null)
    startSettingEdit(row, 0)
  }

  // ---------- settings

  /** Edits setting `index` of `row` (the cursor's line). */
  function startSettingEdit(row: ProviderRow, index: number, clear = false) {
    const key = settingKeys[index]
    const reason = locked(row, key)
    if (reason) return say(reason, 'error')
    setSub(index)
    setSubEdit(true)
    setPick(0)
    setNavigated(false)
    setMode('insert')
    if (key === 'scopes') {
      setPicker(clear ? startScopes({ ...row, scopes: [] }) : startScopes(row))
      setEdit('')
      tell(
        '打字找 scope，Enter 加入；清單沒有的也可以直接加；Backspace 拿掉最後一個；Tab 或 Esc 完成',
        '打字找 scope，Enter 加入；清單沒有的也可以直接加；Backspace 拿掉最後一個；什麼都沒打時 Enter 或 Tab 完成，Esc 放棄',
      )
      return
    }
    setPicker(null)
    setEdit(
      clear ? '' : key === 'clientSecret' ? row.secret : settingText(row, key),
    )
    if (key === 'clientSecret')
      say(
        row.base?.hasSecret
          ? '輸入新的 Client Secret 會換掉已儲存的；留空就不變'
          : 'Client Secret 加密後儲存，之後不會再顯示',
      )
  }

  /** Writes the setting being edited; the line as it then is, or null when refused. */
  function commitSetting(): ProviderRow | null {
    if (!current || !setting) return null
    if (setting === 'scopes') {
      if (!picker) return current
      const next = { ...current, scopes: picker }
      putRow(next)
      setPicker(null)
      return next
    }
    const next = settingPatch(current, setting, edit)
    if (typeof next === 'string') {
      say(next, 'error')
      return null
    }
    putRow(next)
    setMessage(null)
    return next
  }

  function endSettingEdit() {
    setSubEdit(false)
    setPicker(null)
    setEdit('')
    setMode('normal')
  }

  /**
   * Tab in a setting: on to the next one, done after the last; Shift-Tab
   * from the first goes back to the line's last cell.
   */
  function nextSetting(move: 'next' | 'prev') {
    const row = commitSetting()
    if (!row || sub === null) return
    const to = sub + (move === 'next' ? 1 : -1)
    if (to >= settingKeys.length) return leaveInsert()
    setCaretPoint(null)
    if (to < 0) {
      const col = columns.indexOf('icon')
      setSub(null)
      setSubEdit(false)
      setPicker(null)
      setCursor((c) => ({ ...c, col }))
      setEdit(providerCellText(row, 'icon'))
      setPick(0)
      setNavigated(false)
      return
    }
    startSettingEdit(row, to)
  }

  /** Enter or Esc in a setting: take it and leave insert mode. */
  function doneSetting() {
    const row = commitSetting()
    if (row) leaveInsert()
  }

  function saveFromSetting() {
    const row = commitSetting()
    if (!row) return
    leaveInsert()
    void save()
  }

  function cancelSetting(what: string) {
    endSettingEdit()
    say(what)
  }

  function addScope(index: number) {
    const option = suggestions().at(index)
    if (!picker || !option) return
    if (!picker.includes(option.value)) setPicker([...picker, option.value])
    setEdit('')
    setPick(0)
    setNavigated(false)
  }

  function removeScope(scope: string) {
    if (!picker || !current) return
    const next = dropScope(current.kind, picker, scope)
    if (typeof next === 'string') return say(next, 'error')
    setPicker(next)
  }

  function runScopes(k: Key): boolean {
    const options = suggestions()
    const choosing = options.length > 0 && (edit.trim() !== '' || navigated)
    switch (k) {
      case '<C-n>':
      case '<Down>':
        setPick(nextPick(options.length, choosing ? pick : -1, 1))
        setNavigated(true)
        return true
      case '<C-p>':
      case '<Up>':
        setPick(nextPick(options.length, choosing ? pick : -1, -1))
        setNavigated(true)
        return true
      case '<CR>':
        if (choosing) addScope(Math.min(pick, options.length - 1))
        else if (edit.trim() !== '') say('scope 是一個字，不能有空白', 'error')
        else doneSetting()
        return true
      case '<Tab>':
        nextSetting('next')
        return true
      case '<S-Tab>':
        nextSetting('prev')
        return true
      case '<Esc>':
        doneSetting()
        return true
      case '<C-c>':
        cancelSetting('已取消編輯 Scopes')
        return true
      case '<BS>':
        if (edit !== '' || !picker) return false
        if (picker.length > 0) removeScope(picker[picker.length - 1])
        return true
      case '<C-s>':
      case '<D-s>':
        saveFromSetting()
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

  function runSetting(k: Key): boolean {
    if (picker) return runScopes(k)
    switch (k) {
      case '<Tab>':
        nextSetting('next')
        return true
      case '<S-Tab>':
        nextSetting('prev')
        return true
      case '<CR>':
      case '<Esc>':
        doneSetting()
        return true
      case '<C-c>':
        cancelSetting('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        saveFromSetting()
        return true
      default:
        if ([...k].length === 1) {
          setEdit((e) => e + k)
          return true
        }
        return false
    }
  }

  /**
   * A click elsewhere while a cell is edited takes what was typed, as Enter
   * would; false when it cannot.
   */
  function finishEditing(): boolean {
    if (mode !== 'insert') return true
    const row = subEdit ? commitSetting() : commitCell(chosenText())
    if (!row) return false
    leaveInsert()
    return true
  }

  // ---------- saving

  function messageFor(code: string, fallback: string): string {
    if (providerProblemMessages[code]) return providerProblemMessages[code]
    const known = errorCodeMessage(code)
    return known === '發生未知錯誤' ? fallback : known
  }

  function reportProblems(found: Map<string, ProviderProblem>): false {
    setProblems(found)
    const first = rows.findIndex((r) => found.has(r.id))
    const p = found.get(rows[first]?.id ?? '')
    // Standard mode saved by itself: the problem stays on its line, the
    // cursor where the user went.
    if (standard) {
      say(
        `${found.size} 個登入方式還沒儲存：${p?.message ?? ''}（改好就會儲存）`,
        'error',
      )
      return false
    }
    if (first >= 0) {
      const field = p?.fields[0] ?? null
      if (p?.fields.some((f) => isSetting(f)))
        setExpanded(new Set(expanded).add(rows[first].id))
      if (isSetting(field)) {
        setExpanded(new Set(expanded).add(rows[first].id))
        setCursor((c) => ({ ...c, row: first }))
        setSub(settingKeys.indexOf(field))
      } else {
        const col = field ? columns.indexOf(field) : -1
        setSub(null)
        setCursor({ row: first, col: col >= 0 ? col : cursor.col })
      }
    }
    say(`${found.size} 個有問題，沒有儲存：${p?.message ?? ''}`, 'error')
    return false
  }

  /** The problems of a 422 answer, by line. */
  function problemsFrom(
    errors: Array<{ id: string; field: string; code: string; message: string }>,
  ): Map<string, ProviderProblem> {
    const fromServer = new Map<string, ProviderProblem>()
    for (const p of errors) {
      const field = problemField(p.field)
      const text = messageFor(p.code, p.message)
      const before = fromServer.get(p.id)
      fromServer.set(p.id, {
        fields: [...(before?.fields ?? []), ...(field ? [field] : [])],
        message: before ? `${before.message}；${text}` : text,
      })
    }
    return fromServer
  }

  /**
   * Saves the buffer (:w). Standard mode saves as it goes (ADR-155): it
   * leaves out `except`, the line being typed in (its settings too), and
   * lines with problems, which wait until they are fixed, as does anything
   * changed meanwhile. The batch is all or nothing, so in standard mode the
   * lines the server finds problems with are held and the rest sent again.
   */
  async function save(except: string | null = null): Promise<boolean> {
    const found = new Map<string, ProviderProblem>()
    for (const [i, row] of rows.entries()) {
      if (row.id === except) continue
      if (states[i] === 'clean' || states[i] === 'moved') continue
      const p = validateProvider(row, rows)
      if (p) found.set(row.id, p)
    }
    if (found.size > 0) {
      reportProblems(found)
      if (!standard) return false
    }
    const held = new Set(found.keys())
    if (except) held.add(except)
    const body = toBatch(rows, held)
    if (body.upserts.length === 0 && body.deletes.length === 0) {
      if (found.size > 0) return false
      if (!standard) say('沒有需要儲存的變更')
      return true
    }
    // What was sent, to tell it from what changed while it was out.
    const sent = new Map(
      rows
        .filter((r, i) => !held.has(r.id) && states[i] !== 'clean')
        .map((r) => [r.id, JSON.stringify(r)]),
    )
    /** Problems the server found, kept on their lines. */
    const late = new Map<string, ProviderProblem>()
    setSaving(true)
    try {
      let { data, error, response } = await api.POST('/oidc-providers/batch', {
        body,
      })
      if (response.status === 422 && error && 'errors' in error) {
        const fromServer = problemsFrom(error.errors)
        if (!standard) return reportProblems(fromServer)
        // All or nothing: the lines at fault wait, the others go again once.
        for (const [id, p] of fromServer) {
          late.set(id, p)
          held.add(id)
          sent.delete(id)
        }
        const again = toBatch(rows, held)
        if (again.upserts.length === 0 && again.deletes.length === 0)
          return reportProblems(new Map([...found, ...late]))
        ;({ data, error, response } = await api.POST('/oidc-providers/batch', {
          body: again,
        }))
        if (response.status === 422 && error && 'errors' in error) {
          for (const [id, p] of problemsFrom(error.errors)) late.set(id, p)
          return reportProblems(new Map([...found, ...late]))
        }
      }
      if (!data) {
        const code = error && 'code' in error ? String(error.code) : ''
        say(
          `${messageFor(code, '儲存失敗，請稍後再試')}；變更仍保留在草稿裡（Client Secret 除外）`,
          'error',
        )
        return false
      }
      const fresh = await reload()
      if (standard) {
        // Lines still unsaved (the one typed in, those with problems, and
        // any changed meanwhile) are laid over what was saved, in the
        // page's order; undo keeps working (rebaseLines).
        const lines = latest.current
        const left = lines.filter(
          (r) =>
            providerStatus(r) !== 'clean' &&
            sent.get(r.id) !== JSON.stringify(r),
        )
        const place = new Map(lines.map((r, i) => [r.id, i]))
        const next = initialRows(fresh, {
          version: DRAFT_VERSION,
          rows: left,
        }).toSorted(
          (a, b) =>
            (place.get(a.id) ?? lines.length) -
            (place.get(b.id) ?? lines.length),
        )
        const problemsLeft = new Map([...found, ...late])
        setLoaded(fresh)
        setRows(next)
        setProblems(problemsLeft)
        setCursor((c) => {
          const at = lines[c.row]?.id
          const i = next.findIndex((r) => r.id === at)
          return { ...c, row: i >= 0 ? i : clamp(c.row, next.length) }
        })
        setSavedAt(Date.now())
        if (late.size > 0) reportProblems(problemsLeft)
        return true
      }
      const next = providerRows(fresh)
      writeDraft(null)
      history.current = { undo: [], redo: [] }
      setLoaded(fresh)
      setRows(next)
      setProblems(new Map())
      setSub(null)
      setCursor((c) => ({ ...c, row: clamp(c.row, next.length) }))
      say(`已儲存：${data.upserted} 個新增或修改，${data.deleted} 個刪除`)
      return true
    } catch {
      say('無法連線至伺服器；變更仍保留在草稿裡（Client Secret 除外）', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  function discard() {
    const fresh = providerRows(loaded)
    writeDraft(null)
    change(fresh)
    setProblems(new Map())
    setSub(null)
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
      tried.current = ''
      await save()
    } else if (cmd === 'e!') discard()
    else if (/^m(ove)?\s*(\d+|\$)$/.test(cmd)) {
      const target = cmd.replace(/^m(ove)?\s*/, '')
      moveLines(ids, (_, count) =>
        target === '$' ? count : Math.max(0, Number(target) - 1),
      )
    } else if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^\d+$/.test(cmd)) moveTo(Number(cmd) - 1, cursor.col)
    else if (cmd) say(`不認得的指令：${cmd}`, 'error')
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
    const range = visual && selection ? selection : counted

    if (p.op) {
      const op = p.op + k
      if (op === 'dd')
        return done(() =>
          sub !== null
            ? say('設定不能刪：zc 收起，或 i 改它的值', 'error')
            : deleteRange(counted),
        )
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
      if (current && (op === 'za' || op === 'zo' || op === 'zc'))
        return done(() =>
          toggleSettings(
            current.id,
            op === 'zo',
            op === 'za' ? undefined : op === 'zo',
          ),
        )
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
          if (sub === null) moveTo(cursor.row, cursor.col + count)
        })
      case 'h':
      case '<Left>':
      case 'b':
      case '<S-Tab>':
        return done(() => {
          if (sub === null) moveTo(cursor.row, cursor.col - count)
        })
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
      case '<M-j>':
      case '<M-Down>':
        return done(() => moveLines(idsIn(range), (from) => from + count))
      case '<M-k>':
      case '<M-Up>':
        return done(() => moveLines(idsIn(range), (from) => from - count))
      case 'g':
      case 'z':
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
      case '<C-s>':
      case '<D-s>':
        return done(() => {
          if (visual) setMode('normal')
          void save()
        })
      case 'x':
        return done(() => {
          if (visual) setMode('normal')
          toggleEnabled(idsIn(range))
        })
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
        case 'X':
          return done(() => {
            setMode('normal')
            deleteRange(range)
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
          if (rows.length === 0) return
          setSub(null)
          setAnchor(cursor.row)
          setMode('visual')
        })
      case 'd':
        pending.current = { count: p.count, op: k }
        return true
      case 'i':
      case 'a':
      case '<CR>':
      case '<F2>':
        return done(() =>
          sub !== null && current
            ? startSettingEdit(current, sub)
            : startInsertAt(cursor.row, cursor.col),
        )
      case 'c':
      case 's':
        return done(() =>
          sub !== null && current
            ? startSettingEdit(current, sub, true)
            : startInsertAt(cursor.row, cursor.col, true),
        )
      case 'o':
        return done(() => openRow(rows.length === 0 ? 0 : cursor.row + 1))
      case 'O':
        return done(() => openRow(cursor.row))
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
    if (subEdit) return runSetting(k)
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
      case '<Esc>': {
        if (dropOpened()) return true
        const row = commitCell(chosenText())
        if (row) leaveInsert()
        return true
      }
      case '<C-c>':
        if (dropOpened()) return true
        setMode('normal')
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>': {
        const row = commitCell(chosenText())
        if (row) {
          leaveInsert()
          void save()
        }
        return true
      }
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

  /** A click on a cell of a provider's line. */
  function pickCell(index: number, col: number, click: Click) {
    if (standard) {
      if (!finishEditing()) return
      setMode('normal')
      setSub(null)
      setCursor({ row: index, col })
      gridRef.current?.focus({ preventScroll: true })
      if (click.extend) return tickRange(tickFrom.current, index)
      if (click.toggle) return toggleTick(index)
      tickFrom.current = index
      // A click edits the cell at once, the caret where it was; a yes/no
      // cell toggles, a list opens, a locked cell says why.
      setCaretPoint({ x: click.x, y: click.y })
      startInsertAt(index, col)
      return
    }
    if (!finishEditing()) return
    setMode('normal')
    setSub(null)
    setCursor({ row: index, col })
    if (click.enter) startInsertAt(index, col)
  }

  /** A click on a setting under a line. */
  function pickSetting(
    index: number,
    li: number,
    click: { enter: boolean; x: number; y: number },
  ) {
    if (!finishEditing()) return
    setMode('normal')
    setCursor((c) => ({ ...c, row: index }))
    const row = rows.at(index)
    if (standard && row) {
      // A click edits the setting at once (the scopes open their picker).
      setSub(li)
      gridRef.current?.focus({ preventScroll: true })
      setCaretPoint({ x: click.x, y: click.y })
      startSettingEdit(row, li)
      return
    }
    if (click.enter && row) startSettingEdit(row, li)
    else {
      setSub(li)
      gridRef.current?.focus({ preventScroll: true })
    }
  }

  /** Starts editing the cursor's cell (or setting) from the keyboard. */
  function editHere(first?: string) {
    setCaretPoint(null)
    const clear = first !== undefined
    // A character typed on the Scopes looks for a scope to add.
    if (sub !== null && current)
      startSettingEdit(current, sub, clear && settingKeys[sub] !== 'scopes')
    else {
      // Typing on a yes/no cell does not toggle it; a click or Space does.
      if (clear && (column === 'enabled' || column === 'trust')) return
      startInsertAt(cursor.row, cursor.col, clear)
    }
    if (clear) setEdit(first)
  }

  /** Ordinary keys on the grid in standard mode; false leaves them to the browser. */
  function standardKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    const page = scroll.page()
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
    // Alt-↑ and Alt-↓ move lines in the order of the login buttons.
    if (e.altKey) {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const step = e.key === 'ArrowUp' ? -1 : 1
        moveLines(targetIds(), (from) => from + step)
        return true
      }
      return false
    }
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const downward = e.key === 'ArrowDown'
        if (e.shiftKey) {
          // Shift ticks lines, from line to line (settings are not ticked).
          const to = clamp(cursor.row + (downward ? 1 : -1))
          tickRange(tickFrom.current, to)
          moveTo(to, cursor.col)
          return true
        }
        tickFrom.current = downward ? down(1) : up(1)
        return true
      }
      case 'ArrowRight':
        if (sub === null) moveTo(cursor.row, cursor.col + 1)
        return true
      case 'ArrowLeft':
        if (sub === null) moveTo(cursor.row, cursor.col - 1)
        return true
      case 'Tab':
        if (sub === null) moveTo(cursor.row, cursor.col + (e.shiftKey ? -1 : 1))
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
        if (sub === null) toggleTick(cursor.row)
        return true
      case 'Delete':
      case 'Backspace':
        if (sub !== null) say('設定不能刪：點它改值，或點箭頭收起', 'error')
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

  /** Keys in the cell editor of a provider's line in standard mode. */
  function standardEditKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      if (finishCell('stay')) {
        tried.current = ''
        void save()
      }
      return true
    }
    if (ctrl || e.altKey) return false
    const options = suggestions()
    const fresh = current && !current.base && column === 'kind'
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const downward = e.key === 'ArrowDown'
        // In a list: its options; otherwise the line below or above.
        if (options.length > 0) return runInsert(downward ? '<Down>' : '<Up>')
        if (finishCell('stay'))
          moveTo(cursor.row + (downward ? 1 : -1), cursor.col)
        return true
      }
      case 'Tab':
        finishCell(e.shiftKey ? 'prev' : 'next')
        return true
      // Enter keeps the cell and goes to the line below, as a spreadsheet;
      // a template taken on a new line goes on to its Client ID.
      case 'Enter': {
        if (fresh) {
          const row = commitCell(chosenText())
          if (row) afterTemplate(row)
          return true
        }
        if (finishCell('stay')) moveTo(cursor.row + 1, cursor.col)
        return true
      }
      // Esc gives the cell up (a new line no template was taken for goes).
      case 'Escape':
        if (dropOpened(true)) return true
        leaveInsert()
        setMessage(null)
        return true
    }
    return false
  }

  /** Keys in a setting's editor in standard mode. */
  function standardSettingKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      saveFromSetting()
      return true
    }
    if (ctrl || e.altKey) return false
    if (picker) {
      switch (e.key) {
        case 'ArrowDown':
          return runScopes('<Down>')
        case 'ArrowUp':
          return runScopes('<Up>')
        case 'Enter':
          return runScopes('<CR>')
        case 'Tab':
          nextSetting(e.shiftKey ? 'prev' : 'next')
          return true
        case 'Escape':
          cancelSetting('已取消編輯 Scopes')
          return true
        case 'Backspace':
          return runScopes('<BS>')
      }
      return false
    }
    switch (e.key) {
      // Enter keeps the setting and goes to the line below, as ↓ does.
      case 'Enter':
      case 'ArrowDown':
      case 'ArrowUp': {
        if (!commitSetting()) return true
        leaveInsert()
        tickFrom.current = e.key === 'ArrowUp' ? up(1) : down(1)
        return true
      }
      case 'Tab':
        nextSetting(e.shiftKey ? 'prev' : 'next')
        return true
      case 'Escape':
        cancelSetting('已取消編輯')
        return true
    }
    return false
  }

  /** The context menu opens on a line: on the ticked ones if it is one of them. */
  function onContextLine(e: React.MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-row-id]')
    const index = el ? rows.findIndex((r) => r.id === el.dataset.rowId) : -1
    if (index < 0) return
    if (mode === 'insert' && !finishEditing()) return
    if (standard) {
      if (!ticked.has(rows[index].id)) setTicked(new Set())
    } else if (mode === 'visual') {
      // On the selection the menu acts on it; elsewhere on that line alone.
      if (selection && index >= selection.from && index <= selection.to) return
      setMode('normal')
    }
    const li = Number(el?.dataset.sub)
    const col = Number(
      (e.target as HTMLElement).closest<HTMLElement>('[data-col]')?.dataset.col,
    )
    setSub(Number.isNaN(li) ? null : li)
    setCursor((c) => ({ row: index, col: Number.isNaN(col) ? c.col : col }))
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
    const chosen = linesOf(ids)
    const n = chosen.length
    const live = chosen.filter((r) => !r.deleted)
    const one = n === 1 ? chosen[0] : null
    const at = rows.length === 0 ? 0 : cursor.row + 1
    // A menu action ends a visual selection, as its key would.
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') setMode('normal')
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
        <ContextMenuSub>
          <ContextMenuSubTrigger>新增登入方式</ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-48">
            {templates.map((t) => (
              <ContextMenuItem
                key={t.id}
                onSelect={act(() => addFromTemplate(t.id, at))}
              >
                <BrandIcon slug={t.icon} className="size-3.5" />
                {t.label}
              </ContextMenuItem>
            ))}
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={act(() => openRow(at))}>
              打字找範本…{keys('o')}
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        {live.length > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={act(() => toggleEnabled(ids))}>
              {live.every((r) => r.enabled) ? '停用' : '啟用'}
              {count}
              {keys('x')}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={act(() => moveLines(ids, (from) => from - 1))}
            >
              上移{keys('Alt-k', 'Alt-↑')}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={act(() => moveLines(ids, (from) => from + 1))}
            >
              下移{keys('Alt-j', 'Alt-↓')}
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={act(() => menuCommand('m', String(cursor.row + 1)))}
            >
              搬到第幾個…{keys(':m')}
            </ContextMenuItem>
          </>
        )}
        {one && !one.deleted && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={act(() => toggleSettings(one.id, false))}
            >
              {expanded.has(one.id) ? '收起設定' : '展開設定'}
              {keys('za')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={act(() => toggleTrust(one))}>
              {one.trustEmail ? '不再信任 email' : '信任 email'}
            </ContextMenuItem>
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

  const feed = useKeyFeed(keymap, 'providers', (k) => {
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
  const settingIndent = gutter + SETTING_INDENT
  const valueWidth = Math.max(
    240,
    Math.min(
      640,
      Math.max(room, layout.width) - settingIndent - SETTING_LABEL - 16,
    ),
  )
  const valueLeft = settingIndent + SETTING_LABEL
  const toDelete = confirming ? linesOf(confirming).filter((r) => r.base) : []

  function editor(width: number, label: string) {
    return (
      <CellEditor
        inputRef={inputRef}
        value={edit}
        label={label}
        width={width}
        options={feed.waiting ? [] : options}
        pick={
          picker
            ? options.length > 0 && (edit.trim() !== '' || navigated)
              ? Math.min(pick, options.length - 1)
              : -1
            : takenIndex(options)
        }
        enterHint={picker ? 'Enter 完成' : undefined}
        caretPoint={caretPoint}
        chips={
          picker && current
            ? picker.map((s) => (
                <ScopeChip
                  key={s}
                  scope={s}
                  locked={scopeLocked(current.kind, s)}
                  onRemove={() => removeScope(s)}
                  comma
                />
              ))
            : undefined
        }
        onChange={(value) => {
          setEdit(value)
          setPick(0)
          setNavigated(false)
        }}
        onKeyDown={(e) => {
          if (!standard)
            return feed.onInsertKeyDown(e, (n) =>
              setEdit(eraseBeforeCaret(inputRef.current, edit, n)),
            )
          if (e.nativeEvent.isComposing) return
          if (subEdit ? standardSettingKey(e) : standardEditKey(e))
            e.preventDefault()
        }}
        onChoose={(i) => {
          if (picker) return addScope(i)
          opened.current = null
          // A clicked suggestion is taken, as Enter takes it: a setting
          // reads the typed text, so it goes in first.
          if (setting) {
            setEdit(options[i].value)
            feed.push(['<CR>'])
            return
          }
          const fresh =
            standard && current && !current.base && column === 'kind'
          const row = commitCell(options[i].value)
          if (!row) return
          if (fresh) afterTemplate(row)
          else leaveInsert()
        }}
      />
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          addLabel="新增登入方式"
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
            { label: '啟用或停用', run: () => toggleEnabled(targetIds()) },
            {
              label: '上移',
              run: () => moveLines(targetIds(), (from) => from - 1),
            },
            {
              label: '下移',
              run: () => moveLines(targetIds(), (from) => from + 1),
            },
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
        aria-label="第三方登入"
        aria-rowcount={rows.length}
        data-pane="providers"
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
                        (c === 'enabled' || c === 'trust') && 'justify-center',
                      )}
                    >
                      {providerLabels[c]}
                    </span>
                  ))}
                </div>

                {rows.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    還沒有第三方登入。
                    {standard ? (
                      '按「新增登入方式」或在這裡按右鍵，'
                    ) : (
                      <>
                        按{' '}
                        <kbd className="font-mono text-foreground">o</kbd>{' '}
                      </>
                    )}
                    選一個範本：Google、GitHub、Discord，或自架的
                    Authentik、Keycloak 等 OIDC 服務。
                  </p>
                )}

                <div>
                  {rows.map((row, index) => {
                    const at = index === cursor.row
                    const selected =
                      selection !== null &&
                      index >= selection.from &&
                      index <= selection.to
                    const open = expanded.has(row.id)
                    const rowProblem = problems.get(row.id)
                    return (
                      <div key={row.id} className="relative">
                        {((at && sub === null) || selected) && (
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
                        {at && sub === null && mode !== 'insert' && (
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
                        <ProviderLine
                          row={row}
                          index={index}
                          layout={layout}
                          state={states[index]}
                          problem={rowProblem}
                          open={open}
                          standard={standard}
                          ticked={standard ? ticked.has(row.id) : null}
                          onTick={(shift) => {
                            if (!finishEditing()) return
                            if (shift) tickRange(tickFrom.current, index)
                            else toggleTick(index)
                          }}
                          onToggle={() => {
                            if (standard && !finishEditing()) return
                            toggleSettings(row.id, false)
                          }}
                          onPick={(col, click) => pickCell(index, col, click)}
                        />
                        {at && mode === 'insert' && !subEdit && (
                          <div
                            data-cell-editor
                            className="absolute top-0 z-30"
                            style={{
                              left: layout.lefts[column],
                              width: layout.widths[column],
                            }}
                          >
                            {editor(
                              layout.widths[column],
                              providerLabels[column],
                            )}
                          </div>
                        )}

                        {open &&
                          settingKeys.map((key, li) => {
                            const on = at && sub === li
                            const typing = on && mode === 'insert' && subEdit
                            const text = settingText(row, key)
                            const bad = rowProblem?.fields.includes(key)
                            return (
                              <div
                                key={key}
                                data-row-id={row.id}
                                data-sub={li}
                                className={cn(
                                  'relative border-b border-rule/40 bg-card/40 text-sm leading-normal',
                                  standard && 'cursor-text',
                                )}
                                style={{ height: ROW_HEIGHT }}
                                onMouseDown={(e) => {
                                  if (
                                    (e.target as HTMLElement).closest(
                                      '[data-cell-editor]',
                                    )
                                  )
                                    return
                                  e.preventDefault()
                                  // Right clicks are the context menu's.
                                  if (e.button !== 0) return
                                  pickSetting(index, li, {
                                    enter: e.detail === 2,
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
                                  style={{ left: gutter }}
                                />
                                <span
                                  className={cn(
                                    'absolute inset-y-0 flex items-center truncate pr-2 text-xs',
                                    bad
                                      ? 'text-destructive'
                                      : 'text-muted-foreground',
                                  )}
                                  style={{
                                    left: settingIndent,
                                    width: SETTING_LABEL,
                                  }}
                                >
                                  {settingLabel(row, key)}
                                </span>
                                <span
                                  className={cn(
                                    'absolute inset-y-0 flex min-w-0 items-center gap-1.5 overflow-hidden px-2 whitespace-nowrap',
                                  )}
                                  style={{ left: valueLeft, width: valueWidth }}
                                >
                                  {key === 'scopes' && row.scopes.length > 0 ? (
                                    row.scopes.map((s, i) => (
                                      <ScopeChip
                                        key={s}
                                        scope={s}
                                        locked={scopeLocked(row.kind, s)}
                                        comma={i < row.scopes.length - 1}
                                      />
                                    ))
                                  ) : text ? (
                                    <span className="truncate">{text}</span>
                                  ) : (
                                    <span className="truncate text-muted-foreground/60">
                                      {settingPlaceholder(row, key)}
                                    </span>
                                  )}
                                </span>
                                {on && !typing && (
                                  <div
                                    aria-hidden
                                    className="pointer-events-none absolute top-0 z-10 border-2 border-kraft/40 group-focus:border-kraft"
                                    style={{
                                      left: valueLeft,
                                      width: valueWidth,
                                      height: ROW_HEIGHT,
                                    }}
                                  />
                                )}
                                {typing && (
                                  <div
                                    data-cell-editor
                                    className="absolute top-0 z-30"
                                    style={{
                                      left: valueLeft,
                                      width: valueWidth,
                                    }}
                                  >
                                    {editor(
                                      valueWidth,
                                      picker
                                        ? '找 scope 或輸入新的'
                                        : settingLabel(row, key),
                                    )}
                                  </div>
                                )}
                              </div>
                            )
                          })}
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          </ContextMenuTrigger>
          {lineMenu()}
        </ContextMenu>
      </div>

      <ConfirmDialog
        open={confirming !== null}
        title="刪除登入方式"
        description={
          <>
            用它登入的帳號連結會一起解除，不能復原；只是暫停的話，取消勾選「啟用」就好。
            <span className="mt-2 block text-foreground">
              {toDelete.map((r) => r.name || r.code).join('、')}
            </span>
          </>
        }
        confirmLabel="刪除"
        pending={saving}
        onConfirm={() => {
          const ids = confirming ?? []
          setConfirming(null)
          deleteLines(ids, true)
          gridRef.current?.focus({ preventScroll: true })
        }}
        onClose={() => {
          setConfirming(null)
          gridRef.current?.focus({ preventScroll: true })
        }}
      />

      <KeyHelp
        standard={standard}
        extra={providerStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={providerKeys}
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
            title={line.text}
          >
            {line.text}
          </span>
        ) : (
          <span className="truncate text-muted-foreground">
            {selection
              ? `已選 ${selection.to - selection.from + 1} 個 · d 刪除 · x 啟用/停用 · Alt-j/k 搬 · Esc 取消`
              : standard
                ? '點格子編輯 · 點箭頭展開 Client ID 等設定 · 點「啟用」啟用或停用 · Alt-↑↓ 調順序 · 右鍵更多動作 · : 指令 · 改完自動儲存'
                : 'hjkl 移動 · o 新增 · i 編輯 · za 展開 Client ID 等設定 · x 啟用/停用 · Alt-j/k 順序 · :w 儲存 · ? 快捷鍵'}
          </span>
        )}
      </div>
    </div>
  )
}

function ProviderLine({
  row,
  index,
  layout,
  state,
  problem,
  open,
  standard,
  ticked,
  onTick,
  onToggle,
  onPick,
}: {
  row: ProviderRow
  index: number
  layout: Layout
  state: LineState
  problem: ProviderProblem | undefined
  /** Whether the line's settings are shown under it. */
  open: boolean
  standard: boolean
  /** Standard mode's tick box: whether it is ticked; null in Vim mode. */
  ticked: boolean | null
  onTick: (shift: boolean) => void
  onToggle: () => void
  onPick: (col: number, click: Click) => void
}) {
  const marker = problem
    ? '!'
    : { clean: '', new: '+', changed: '~', deleted: '-', moved: '↕' }[state]
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  const muted = 'text-muted-foreground'
  // A problem with a setting shows on the line too, by the arrow.
  const settingBad = problem?.fields.some((f) => isSetting(f))

  function content(c: ProviderColumn, col: number): React.ReactNode {
    const bad = problem?.fields.includes(c) && 'text-destructive'
    switch (c) {
      case 'kind':
        return (
          <span key={c} data-col={col} className={cn(cell, bad)}>
            <span
              className={cn('truncate', !row.template && !row.base && muted)}
            >
              {row.base || row.template ? kindLabels[row.kind] : '選範本'}
            </span>
          </span>
        )
      case 'name':
        return (
          <span key={c} data-col={col} className={cn(cell, 'gap-1', bad)}>
            <button
              type="button"
              tabIndex={-1}
              aria-label={open ? '收起設定' : '展開設定'}
              aria-expanded={open}
              onMouseDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (e.button === 0) onToggle()
              }}
              className={cn(
                '-ml-1 shrink-0 hover:text-foreground',
                settingBad ? 'text-destructive' : muted,
              )}
            >
              {open ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
            </button>
            <span className="truncate">{row.name}</span>
            {row.secret && (
              <span className="ml-2 shrink-0 text-xs text-kraft">新密鑰</span>
            )}
          </span>
        )
      case 'code':
        return (
          <span key={c} data-col={col} className={cn(cell, bad)}>
            {row.code}
          </span>
        )
      case 'icon':
        return (
          <span key={c} data-col={col} className={cn(cell, 'gap-2', bad)}>
            <BrandIcon slug={row.icon} />
            <span className={cn('truncate', !row.icon && muted)}>
              {row.icon || '預設'}
            </span>
          </span>
        )
      case 'enabled':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'justify-center', muted, bad)}
          >
            {row.enabled && (
              <CheckIcon className="size-4 text-foreground" aria-label="啟用" />
            )}
          </span>
        )
      case 'trust':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'justify-center', muted, bad)}
          >
            {row.trustEmail && (
              <CheckIcon
                className="size-4 text-foreground"
                aria-label="信任 email"
              />
            )}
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
        !row.enabled && !row.deleted && 'text-muted-foreground',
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
          problem || state === 'deleted' ? 'text-destructive' : 'text-kraft',
          ticked !== null && 'cursor-pointer',
        )}
        title={
          problem?.message ??
          (state === 'moved'
            ? standard
              ? '順序變了'
              : '順序變了（:w 儲存）'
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
        {marker}
      </span>
      {providerColumns.map((c, col) => content(c, col))}
    </div>
  )
}

/** A scope as the Scopes line shows it, in the picker with a button to take it off. */
function ScopeChip({
  scope,
  locked,
  onRemove,
  comma,
}: {
  scope: string
  locked: boolean
  onRemove?: () => void
  comma?: boolean
}) {
  return (
    <span className="flex h-6 shrink-0 items-center gap-1 text-sm text-foreground">
      {scope}
      {locked ? (
        <LockIcon
          aria-label="一定要有"
          className="size-3 text-muted-foreground"
        />
      ) : (
        onRemove && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`移除 ${scope}`}
            className="text-muted-foreground hover:text-destructive"
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onRemove()
            }}
          >
            <XIcon className="size-3" />
          </button>
        )
      )}
      {comma && <span className="-ml-0.5 text-muted-foreground">,</span>}
    </span>
  )
}
