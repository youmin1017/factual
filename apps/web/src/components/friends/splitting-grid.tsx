import { Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CommandLine } from '#/components/command-line'
import { CopyButton } from '#/components/copy-button'
import { ConfirmDialog } from '#/components/dialogs'
import { StandardBar } from '#/components/standard-bar'
import { TreeLines } from '#/components/tree-lines'
import { Checkbox } from '#/components/ui/checkbox'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '#/components/ui/context-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#/components/ui/tooltip'
import { api } from '#/lib/api'
import { errorCodeMessage } from '#/lib/apiError'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { formatAmount } from '#/lib/money'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import { parseTsv, rankCell, toTsv } from '#/lib/register'
import {
  acceptLine,
  applyMemberPick,
  askedUsername,
  balanceOf,
  becomesChoices,
  becomesHint,
  becomesOf,
  becomesPatch,
  becomesText,
  budgetOptions,
  budgetPatch,
  budgetText,
  changedSince,
  copyGroup,
  deleteBlocked,
  dropMember,
  editBlocked,
  editHint,
  editPatch,
  editText,
  expenseCount,
  groupInviteOf,
  hasFriendPage,
  heldWith,
  insertIndex,
  inviteHint,
  inviteLine,
  inviteText,
  inviteUrl,
  isBlankNewParty,
  keepOrder,
  kindLabels,
  lockedReason,
  memberBalance,
  memberGuides,
  memberKindBlocked,
  memberKindPatch,
  memberKinds,
  memberLineLocked,
  memberLocked,
  memberName,
  memberOptions,
  memberPending,
  membersText,
  mergesOf,
  newKinds,
  newPartyRow,
  openInvite,
  openShare,
  partiesFromCells,
  partyBalanceHint,
  partyBalanceText,
  partyCellText,
  partyCells,
  partyColumns,
  partyLabels,
  partyPatch,
  partyProblemColumn,
  partyProblemMessage,
  partyRows,
  partyStatus,
  placeByKind,
  policyLabels,
  registered,
  requestOf,
  rowIdOf,
  savedBecomes,
  shareLine,
  shareText,
  shareUrl,
  takeMember,
  toBatch,
  uninviteLine,
  unshareLine,
  validateParty,
  visibleLines,
} from '#/lib/splitting'
import { plainWords, rebaseLines } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, splittingKeys, splittingStandard } from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import type { Key, Keymap } from '#/lib/keymap'
import type { Friend, Group } from '#/lib/split'
import type {
  BudgetChoice,
  EditPolicy,
  FriendRequest,
  GroupInvite,
  PartyLine as Line,
  MemberPick,
  PartyColumn,
  PartyKind,
  PartyProblem,
  PartyRow,
  PartyStatus,
  PlaceholderTarget,
} from '#/lib/splitting'
import type { TreeGuide } from '#/lib/tree'
import type { Suggestion } from '../register/cell-editor'

// The 分帳 page (ADR-116): groups and friends as one grid, edited as the
// accounts page is (ADR-108) and saved with :w in one request; gx opens a
// friend's or group's expenses. A placeholder friend's 邀請 cell holds the
// link that lets them register as themselves (ADR-132): :invite makes or
// copies it, :uninvite revokes it. Drafts kept locally (ADR-043); a link's
// token never goes into one. In standard mode (ADR-155) a click edits,
// lines are ticked, a context menu acts on them and each change is saved as
// it is made, a setting of 設定為 after its confirmation. A group's line
// unfolds (za) into its members' lines (ADR-193), whose 類型 makes a member
// a friend or only a member again; the cursor moves over the lines shown,
// the buffer holds the rows (people included), and a member line's changes
// are its person's.

const ROW_HEIGHT = 32
const GUTTER = 28
/** Standard mode's gutter: a tick box beside the marker (ADR-155). */
const STANDARD_GUTTER = 52
// Each as wide as what it shows: the name takes a member line's indent,
// lock and 分帳 link; 可修改 takes 記錄者和管理者, 邀請 and 分享 the copy
// button.
const widths: Record<PartyColumn, number> = {
  name: 220,
  kind: 56,
  members: 200,
  budget: 112,
  count: 48,
  balance: 112,
  archived: 48,
  edit: 120,
  invite: 104,
  becomes: 120,
  share: 96,
}
const stretch: Partial<Record<PartyColumn, number>> = {
  name: 0.4,
  members: 0.6,
}
/** Where a group's arrow's middle is in its name cell, for the tree lines (rem). */
const GROUP_ARROW = 0.6875
const rightColumns: ReadonlySet<PartyColumn> = new Set(['count', 'balance'])

interface Layout {
  lefts: Record<PartyColumn, number>
  widths: Record<PartyColumn, number>
  template: string
  width: number
}

function layoutOf(room: number, gutter: number): Layout {
  const least = partyColumns.reduce((sum, c) => sum + widths[c], gutter)
  const extra = Math.max(0, room - least)
  const lefts = {} as Record<PartyColumn, number>
  const sized = {} as Record<PartyColumn, number>
  let x = gutter
  for (const c of partyColumns) {
    sized[c] = widths[c] + Math.floor(extra * (stretch[c] ?? 0))
    lefts[c] = x
    x += sized[c]
  }
  return {
    lefts,
    widths: sized,
    template: `${gutter}px ${partyColumns.map((c) => `${sized[c]}px`).join(' ')}`,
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

/** The settings of 設定為 asked about before they are saved (ADR-153), by line and in words. */
interface Confirming {
  ids: Array<string>
  names: Array<string>
}

/** This page's Vim words in messages and hints, and what standard mode says instead. */
const PLAIN_HERE: Array<[RegExp, string]> = [
  [/按 u 復原或 dd 取消/g, '按 Ctrl-Z 復原'],
  [/dd (拒絕|收回)/g, 'Delete $1'],
  [/（x）/g, '（右鍵「封存」）'],
  [/（gx）/g, ''],
  [/（:w 和群組一起儲存）/g, ''],
  [/（:w 儲存；/g, '（'],
  [/（:w 儲存）/g, ''],
  [/先 :w 儲存/g, '先儲存'],
  [/:w (儲存)?後/g, '儲存後'],
  [/按 i 從清單改/g, '點這一格從清單改'],
  [/；i (取消|讓)/g, '；點這一格$1'],
]

/** The number of changes a batch carries. */
function batchSize(body: ReturnType<typeof toBatch>): number {
  return (
    body.requests.length +
    body.acceptRequests.length +
    body.declineRequests.length +
    body.friends.length +
    body.groups.length +
    body.deleteFriends.length +
    body.deleteGroups.length +
    body.invites.length +
    body.revokeInvites.length +
    body.shares.length +
    body.revokeShares.length +
    body.merges.length
  )
}

const DRAFT_KEY = 'factual:splitting'
// 2: people who are only group members are rows of their own (ADR-193); a
// draft from before would make them friends again.
const DRAFT_VERSION = 2

interface Draft {
  version: number
  rows: Array<PartyRow>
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

function writeDraft(rows: Array<PartyRow> | null): void {
  try {
    if (!rows) localStorage.removeItem(DRAFT_KEY)
    else
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ version: DRAFT_VERSION, rows } satisfies Draft),
      )
  } catch {
    // Drafts are a convenience (ADR-043).
  }
}

/** The budget a draft's saved line was recorded in (drafts from before the 帳本 column). */
function savedBudgetOf(row: PartyRow): string | null {
  const base = row.base as { budgetId?: string | null } | null
  return base?.budgetId ?? null
}

/** The saved lines, with a draft's changes on top (saved lines it no longer has are kept). */
function initialRows(
  saved: Array<PartyRow>,
  draft: Draft | null,
): Array<PartyRow> {
  if (!draft) return saved
  const fresh = new Map(saved.map((r) => [r.id, r]))
  const out: Array<PartyRow> = []
  for (const draftRow of draft.rows) {
    // Drafts written before lines had a link or could be accepted lack them.
    const older: Partial<PartyRow> = draftRow
    const d: PartyRow = {
      ...draftRow,
      invite: older.invite ?? null,
      accepted: older.accepted ?? false,
      share: older.share ?? null,
      budgetId: older.budgetId ?? savedBudgetOf(draftRow),
      // Drafts from before the 設定為 column: as saved.
      becomes:
        older.becomes !== undefined
          ? older.becomes
          : becomesOf(
              (draftRow.base as { becomes?: PlaceholderTarget | null } | null)
                ?.becomes,
            ),
      // Drafts from before the 可修改 column: as saved.
      allowEdits:
        older.allowEdits ??
        (draftRow.base as { iAllow?: boolean } | null)?.iAllow ??
        false,
      editPolicy:
        older.editPolicy ??
        (draftRow.base as { editPolicy?: EditPolicy } | null)?.editPolicy ??
        'recorder',
    }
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
  let next = out
  for (const r of fresh.values())
    next = next.toSpliced(insertIndex(next, r.kind, next.length), 0, r)
  return next
}

interface Props {
  me: string
  groups: Array<Group>
  friends: Array<Friend>
  /** Open friend requests sent and received (ADR-139). */
  requests: Array<FriendRequest>
  /** Groups the caller is invited to (M15). */
  invites: Array<GroupInvite>
  /** The caller's budgets, for the 帳本 column (ADR-129). */
  budgets: Array<BudgetChoice>
  minorUnits: number
  keymap: Keymap
  /** Fetches the groups, friends and requests again (after :w). */
  reload: () => Promise<{
    groups: Array<Group>
    friends: Array<Friend>
    requests: Array<FriendRequest>
    invites: Array<GroupInvite>
  }>
}

/**
 * The line and column the cursor was on, kept while the app runs so that
 * coming back (Ctrl-o after gx, ADR-124) finds it where it was.
 */
let lastSpot: { id: string; col: number } | null = null

/** The groups unfolded into their members' lines, kept while the app runs. */
let lastOpen: ReadonlySet<string> = new Set()

/** Which part of the page a line is in, for the rule between them. */
function sectionOf(line: Line): PartyKind {
  return line.ref ? 'group' : line.kind
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(splittingKeys)

export function SplittingGrid({
  me,
  groups,
  friends,
  requests,
  invites,
  budgets,
  minorUnits,
  keymap,
  reload,
}: Props) {
  const navigate = useNavigate()
  const [room, setRoom] = useState(0)
  /**
   * Standard mode (ADR-155): a click edits, lines are ticked, a context
   * menu acts on them, and each change is saved as it is made.
   */
  const standard = useStandardMode()
  const layout = layoutOf(room, standard ? STANDARD_GUTTER : GUTTER)
  const columns = partyColumns
  const [rows, setRows] = useState<Array<PartyRow>>(() =>
    initialRows(partyRows(groups, friends, me, requests, invites), readDraft()),
  )
  /** The groups unfolded into their members' lines (ADR-193). */
  const [shownGroups, setShownGroups] = useState<ReadonlySet<string>>(lastOpen)
  const [cursor, setCursor] = useState(() => {
    const row = visibleLines(rows, lastOpen).findIndex(
      (r) => r.id === lastSpot?.id,
    )
    return row < 0 ? { row: 0, col: 0 } : { row, col: lastSpot?.col ?? 0 }
  })
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(() =>
    readDraft() ? { text: '已還原上次未儲存的變更', tone: 'info' } : null,
  )
  const [problems, setProblems] = useState<Map<string, PartyProblem>>(new Map())
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [help, setHelp] = useState(false)
  /** The settings about to be saved, asked about first (ADR-153: what moves stays moved). */
  const [confirming, setConfirming] = useState<Confirming | null>(null)
  /** The members picker (ADR-120), while a group's 成員 cell is edited. */
  const [picker, setPicker] = useState<MemberPick | null>(null)
  /**
   * Tokens of the links made here, by link id (the server shows them once;
   * without an encryption key it does not keep them, ADR-135). Used only
   * while the server still lists the link open.
   */
  const [tokens, setTokens] = useState<ReadonlyMap<string, string>>(new Map())
  /** The line and link last copied, for its button to show it (a new `at` each time). */
  const [copied, setCopied] = useState<{
    id: string
    what: 'invite' | 'share'
    at: number
  } | null>(null)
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
    undo: Array<Array<PartyRow>>
    redo: Array<Array<PartyRow>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const opened = useRef<{ id: string; from: typeof cursor } | null>(null)
  /** The lines a command typed on ticked lines, or picked from the menu, acts on. */
  const commandIds = useRef<Array<string> | null>(null)
  /** The line a Shift-click ticks from. */
  const tickFrom = useRef(0)
  /** The changes the last automatic save tried, not tried again unchanged. */
  const tried = useRef('')
  /** The text the last copy put on the clipboard, and its lines, to paste them themselves. */
  const copiedText = useRef('')
  const yanked = useRef<Array<PartyRow>>([])
  /**
   * The rows as they are now: for a save that ends later, and for a change
   * made in the same event as another (a click that leaves a cell).
   */
  const latest = useRef(rows)
  /** Lines the server refused, as they were then: they wait until changed (standard mode). */
  const rejected = useRef(new Map<string, string>())

  const states: Array<PartyStatus> = rows.map((r) => partyStatus(r, me))
  const dirty = states.filter((s) => s !== 'clean').length
  /** The lines shown: the rows, the people as members of unfolded groups. */
  const lines = visibleLines(rows, shownGroups)
  const guides = memberGuides(lines)
  const current = lines.at(cursor.row)
  const scroll = useGridScroll(scrollRef, { line: cursor.row })
  /** The row the cursor's line stands for (a member line's person). */
  const currentRow = current
    ? (rows.find((r) => r.id === rowIdOf(current.id)) ?? current)
    : undefined
  const column = columns[cursor.col]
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
  const spotId = current?.id
  useEffect(() => {
    lastSpot = spotId ? { id: spotId, col: cursor.col } : null
  }, [spotId, cursor.col])
  useEffect(() => {
    writeDraft(rows.some((r) => partyStatus(r, me) !== 'clean') ? rows : null)
  }, [rows, me])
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
  useEffect(() => {
    lastOpen = shownGroups
  }, [shownGroups])

  // Standard mode saves as it goes (ADR-155): a change is saved as soon as
  // no cell is being typed in (the line being typed in waits). The same
  // changes are not tried twice.
  useEffect(() => {
    if (!standard || saving || mode === 'command') return
    const except = mode === 'insert' && current ? rowIdOf(current.id) : null
    const waiting = rows.filter(
      (r, i) => states[i] !== 'clean' && r.id !== except,
    )
    if (waiting.length === 0) return
    const signature = JSON.stringify([waiting, rows.map((r) => r.id)])
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // ---------- buffer changes

  /** Sets the rows; `latest` at once, so that a second change in the same event builds on the first. */
  function put(next: Array<PartyRow>) {
    latest.current = next
    setRows(next)
  }

  function change(next: Array<PartyRow>) {
    history.current.undo.push(latest.current)
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    put(next)
  }

  function clearProblem(id: string) {
    const key = rowIdOf(id)
    if (!problems.has(key)) return
    const rest = new Map(problems)
    rest.delete(key)
    setProblems(rest)
  }

  /** The lines `list` gives, with the groups unfolded in `unfolded`. */
  function linesFor(
    list: Array<PartyRow>,
    unfolded: ReadonlySet<string> = shownGroups,
  ): Array<Line> {
    return visibleLines(list, unfolded)
  }

  /**
   * Where the line `id` is among the lines of `list`: that line, else the
   * first showing the same row; -1 when none does.
   */
  function lineIndex(
    list: Array<PartyRow>,
    id: string,
    unfolded: ReadonlySet<string> = shownGroups,
  ): number {
    const shown = linesFor(list, unfolded)
    const at = shown.findIndex((l) => l.id === id)
    return at >= 0 ? at : shown.findIndex((l) => rowIdOf(l.id) === rowIdOf(id))
  }

  /** The row a new line goes by: the line's own, or its group's for a member line. */
  function rowIndexOf(line: Line | undefined): number {
    if (!line) return -1
    const id = line.ref ? line.ref.group : line.id
    return latest.current.findIndex((r) => r.id === id)
  }

  /** Patches a line's row (a member line's person); `id` is a line's or a row's. */
  function patchRow(lineId: string, patch: Partial<PartyRow>) {
    const id = rowIdOf(lineId)
    const now = latest.current
    const i = now.findIndex((r) => r.id === id)
    if (i < 0) return
    const row = { ...now[i], ...patch }
    if (JSON.stringify(row) === JSON.stringify(now[i])) return
    let next = now.with(i, row)
    if (patch.kind && patch.kind !== now[i].kind) {
      next = placeByKind(next, id)
      // The cursor stays on its line (a member line stays under its group).
      const at = current?.id ?? lineId
      setCursor((c) => ({ ...c, row: Math.max(0, lineIndex(next, at)) }))
    }
    change(next)
    clearProblem(id)
  }

  /** Changes rows by id as one undo step; returns how many changed. */
  function patchRows(
    ids: Array<string>,
    patchOf: (row: PartyRow) => Partial<PartyRow> | null,
  ): number {
    let next = latest.current
    const changed: Array<string> = []
    for (const id of new Set(ids.map(rowIdOf))) {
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
    const rest = new Map(problems)
    for (const id of changed) rest.delete(id)
    if (rest.size !== problems.size) setProblems(rest)
    return changed.length
  }

  /**
   * Standard mode saved as it went: an undo or redo step is laid over what
   * is saved (rebaseLines); a request answered since cannot come back.
   */
  function rebased(step: Array<PartyRow>): Array<PartyRow> {
    if (!standard) return step
    return rebaseLines(step, latest.current).filter(
      (r) => r.base || r.kind !== 'request',
    )
  }

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(latest.current)
    const back = rebased(prev)
    if (standard) say('已復原')
    put(back)
    setCursor((c) => ({ ...c, row: clamp(c.row, linesFor(back).length) }))
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(latest.current)
    const forth = rebased(next)
    if (standard) say('已重做')
    put(forth)
    setCursor((c) => ({ ...c, row: clamp(c.row, linesFor(forth).length) }))
  }

  /** A message or hint in standard mode's words (ADR-155): its keys for Vim's, no :w. */
  function words(text: string): string {
    if (!standard) return text
    return PLAIN_HERE.reduce(
      (t, [from, to]) => t.replace(from, to),
      plainWords(text),
    )
  }

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text: words(text), tone })
  }

  /** The Vim wording of a message, or standard mode's (ADR-155). */
  function tell(vim: string, plain: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plain : vim, tone })
  }

  function clamp(row: number, length = lines.length) {
    return Math.max(0, Math.min(row, length - 1))
  }

  function moveTo(row: number, col: number) {
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, columns.length - 1)),
    })
  }

  function idsIn({ from, to }: Range): Array<string> {
    return lines.slice(from, to + 1).map((r) => r.id)
  }

  /** The lines of `ids`, in the grid's order. */
  function linesOf(ids: Array<string>): Array<Line> {
    const set = new Set(ids)
    return lines.filter((r) => set.has(r.id))
  }

  /**
   * What an action acts on (ADR-154): the ticked lines (standard mode),
   * else the visual selection, else the cursor's line.
   */
  function targetIds(): Array<string> {
    if (standard && ticked.size > 0)
      return lines.filter((r) => ticked.has(r.id)).map((r) => r.id)
    if (selection) return idsIn(selection)
    return current ? [current.id] : []
  }

  // ---------- claim links (ADR-132)

  /** A friend line's open link token: as made here, or as the server keeps it (ADR-135). */
  function tokenOf(row: PartyRow): string | null {
    const open = openInvite(row)
    if (row.invite || !open) return null
    return open.token ?? tokens.get(open.id) ?? null
  }

  /** `:invite`: a new link on :w, or the open one copied. */
  function invite(row: PartyRow | undefined) {
    if (!row) return
    const result = inviteLine(row, () => crypto.randomUUID())
    if (result === 'copy') return void copyInvite(row)
    if (typeof result === 'string') return say(result, 'error')
    patchRow(row.id, result)
    say(`${row.name} 的邀請連結會在 :w 儲存後產生，並自動複製`)
  }

  /** `:uninvite`: revokes the open link (or drops the one not saved yet). */
  function uninvite(row: PartyRow | undefined) {
    if (!row) return
    const result = uninviteLine(row)
    if (typeof result === 'string') return say(result, 'error')
    patchRow(row.id, result)
    say(
      result.invite
        ? `${row.name} 的邀請連結 :w 儲存後作廢`
        : '已取消新的邀請連結',
    )
  }

  async function copyInvite(row: PartyRow) {
    const token = tokenOf(row)
    if (!token)
      return say(
        '伺服器沒有設定 FACTUAL_ENCRYPTION_KEY，連結只能在建立時複製；要再給就 :invite 換一條新的',
        'error',
      )
    await copy(inviteUrl(window.location.origin, token), row.id, 'invite')
  }

  // ---------- share links (ADR-134)

  function shareTokenOf(row: PartyRow): string | null {
    const open = openShare(row)
    if (row.share || !open) return null
    return open.token ?? tokens.get(open.id) ?? null
  }

  /** `:share`: a new read-only link on :w, or the open one copied. */
  function share(row: PartyRow | undefined) {
    if (!row) return
    const result = shareLine(row, me, () => crypto.randomUUID())
    if (result === 'copy') return void copyShare(row)
    if (typeof result === 'string') return say(result, 'error')
    patchRow(row.id, result)
    say(
      `拿到分享連結的人都能看到「${row.name}」的分帳和裡面每個人的名字（包括還沒有帳號的朋友），看不到你的帳本；:w 後產生並複製`,
    )
  }

  /** `:unshare`: revokes the open link (or drops the one not saved yet). */
  function unshare(row: PartyRow | undefined) {
    if (!row) return
    const result = unshareLine(row)
    if (typeof result === 'string') return say(result, 'error')
    patchRow(row.id, result)
    say(
      result.share
        ? `「${row.name}」的分享連結 :w 儲存後停用`
        : '已取消新的分享連結',
    )
  }

  async function copyShare(row: PartyRow) {
    const token = shareTokenOf(row)
    if (!token)
      return say(
        '伺服器沒有設定 FACTUAL_ENCRYPTION_KEY，連結只能在建立時複製；要再給就 :share 換一條新的',
        'error',
      )
    await copy(shareUrl(window.location.origin, token), row.id, 'share')
  }

  /** Copies a line's link; its button shows the copy when it worked. */
  async function copy(url: string, id: string, what: 'invite' | 'share') {
    const name = what === 'share' ? '分享連結' : '邀請連結'
    try {
      await navigator.clipboard.writeText(url)
      setCopied({ id, what, at: Date.now() })
      say(`已複製${name}：${url}`)
    } catch {
      say(`複製不了，請自己選取：${url}`)
    }
  }

  /** `:accept`: marks a request received to be accepted on :w (again to unmark). */
  function accept(row: PartyRow | undefined) {
    if (!row) return
    const result = acceptLine(row)
    if (typeof result === 'string') return say(result, 'error')
    patchRow(row.id, result)
    say(result.accepted ? `${row.name} 的邀請會在 :w 儲存後接受` : '已取消接受')
  }

  // ---------- line commands

  /**
   * A new line below or above the cursor's, of its kind unless `of` says.
   * On a member line it adds members: its group's 成員 picker (ADR-193).
   */
  function openRow(after: boolean, of?: PartyKind) {
    if (current?.ref && of === undefined) return addMembersTo(current.ref.group)
    const kind: PartyKind =
      of ?? (current?.kind === 'group' ? 'group' : 'friend')
    const row = newPartyRow(crypto.randomUUID(), kind)
    const now = latest.current
    const by = rowIndexOf(current)
    const at = insertIndex(
      now,
      kind,
      now.length === 0 ? 0 : by < 0 ? now.length : by + (after ? 1 : 0),
    )
    const next = now.toSpliced(at, 0, row)
    change(next)
    opened.current = { id: row.id, from: cursor }
    setCursor({
      row: Math.max(0, lineIndex(next, row.id)),
      col: columns.indexOf('name'),
    })
    setEdit('')
    setPick(0)
    setNavigated(false)
    setCaretPoint(null)
    setMode('insert')
    say(
      kind === 'group'
        ? '輸入群組名稱；Tab 到類型（可改成朋友）、成員'
        : '輸入朋友的名字（有帳號的朋友打 @帳號，對方接受後成為朋友）；Tab 到類型可改成群組',
    )
  }

  /** Esc on a new line left empty takes it away again. */
  function dropOpened(): boolean {
    const o = opened.current
    opened.current = null
    if (!o || !current || current.id !== o.id) return false
    if (edit.trim() !== '' || current.base || current.name) return false
    history.current.undo.pop()
    const next = latest.current.filter((r) => r.id !== o.id)
    put(next)
    setCursor({
      row: clamp(o.from.row, linesFor(next).length),
      col: o.from.col,
    })
    setMode('normal')
    say('已取消新增')
    return true
  }

  // ---------- operations on lines by id (ADR-154): the Vim keys and the
  // standard layer both call these

  /**
   * Saved lines are marked deleted (until :w in Vim mode; standard mode
   * saves it at once); new ones go. Lines all marked already have the mark
   * taken off. False when nothing was done.
   */
  function deleteLines(ids: Array<string>): boolean {
    const now = latest.current
    const targets = linesOf(ids)
    if (targets.length === 0) return false
    // A member line is the person's place in the group (ADR-193).
    if (targets.some((t) => t.ref)) {
      say(
        '成員列不能刪除：在群組的成員欄移除他；不再直接分帳就把類型改成成員',
        'error',
      )
      return false
    }
    if (targets.every((t) => t.deleted)) {
      const gone = new Set(targets.map((t) => t.id))
      setTicked(new Set())
      change(now.map((r) => (gone.has(r.id) ? { ...r, deleted: false } : r)))
      say(`已取消 ${gone.size} 列的刪除標記`)
      return true
    }
    for (const t of targets) {
      const reason = deleteBlocked(t, now)
      if (reason) {
        say(reason, 'error')
        return false
      }
    }
    const gone = new Set(targets.map((t) => t.id))
    const first = lines.findIndex((r) => gone.has(r.id))
    const next = now.flatMap((r) =>
      !gone.has(r.id) ? [r] : r.base ? [{ ...r, deleted: true }] : [],
    )
    setTicked(new Set())
    change(next)
    setCursor((c) => ({ ...c, row: clamp(first, linesFor(next).length) }))
    tell(
      `已標記刪除 ${targets.length} 列（:w 儲存後才會刪除，往來帳戶也會一起刪掉），u 可以復原`,
      `已刪除 ${targets.length} 列（往來帳戶也會一起刪掉），Ctrl-Z 可以復原`,
    )
    return true
  }

  /** `dd`, `V d`: the lines of the range. */
  function deleteRange(range: Range) {
    deleteLines(idsIn(range))
  }

  /**
   * A `:` command's change on several lines, as one step: each line takes
   * the patch `patchOf` gives, or is passed over with its reason; `done`
   * says what changed. One line is the command's own function's.
   */
  function markLines(
    ids: Array<string>,
    patchOf: (row: PartyRow) => Partial<PartyRow> | string | null,
    done: (n: number) => void,
  ) {
    let why = ''
    const n = patchRows(ids, (r) => {
      const p = patchOf(r)
      if (typeof p !== 'string') return p
      why ||= p
      return null
    })
    if (n === 0) return say(why || '沒有改變', 'error')
    done(n)
  }

  function inviteLines(ids: Array<string>) {
    const picked = linesOf(ids)
    if (picked.length <= 1) return invite(picked.at(0))
    markLines(
      ids,
      (r) => {
        const result = inviteLine(r, () => crypto.randomUUID())
        return result === 'copy' ? '已經有邀請連結；一位一位複製' : result
      },
      (n) => say(`${n} 位朋友的邀請連結會在 :w 儲存後產生`),
    )
  }

  function uninviteLines(ids: Array<string>) {
    const picked = linesOf(ids)
    if (picked.length <= 1) return uninvite(picked.at(0))
    markLines(ids, uninviteLine, (n) => say(`${n} 條邀請連結 :w 儲存後作廢`))
  }

  function acceptLines(ids: Array<string>) {
    const picked = linesOf(ids)
    if (picked.length <= 1) return accept(picked.at(0))
    markLines(
      ids,
      (r) => {
        const result = acceptLine(r)
        return typeof result === 'string' ? result : { accepted: true }
      },
      (n) => say(`${n} 個邀請會在 :w 儲存後接受`),
    )
  }

  function shareLines(ids: Array<string>) {
    const picked = linesOf(ids)
    if (picked.length <= 1) return share(picked.at(0))
    markLines(
      ids,
      (r) => {
        const result = shareLine(r, me, () => crypto.randomUUID())
        return result === 'copy' ? '已經有分享連結；一條一條複製' : result
      },
      (n) =>
        say(
          `拿到分享連結的人都能看到那些分帳和裡面每個人的名字，看不到你的帳本；${n} 條連結 :w 後產生`,
        ),
    )
  }

  function unshareLines(ids: Array<string>) {
    const picked = linesOf(ids)
    if (picked.length <= 1) return unshare(picked.at(0))
    markLines(ids, unshareLine, (n) => say(`${n} 條分享連結 :w 儲存後停用`))
  }

  /** `:archive` and `:unarchive`: groups archived or taken out of the archive. */
  function archiveLines(ids: Array<string>, on: boolean) {
    const picked = linesOf(ids)
    if (picked.length <= 1) {
      const row = picked.at(0)
      if (row && row.archived !== on) toggleArchived(row)
      return
    }
    markLines(
      ids,
      (r) =>
        lockedReason(r, 'archived') ??
        (r.archived === on ? null : { archived: on }),
      (n) =>
        say(
          on
            ? `${n} 個群組會封存：往來帳戶關閉、分帳不能再改（:w 儲存；要先結清）`
            : `${n} 個群組會取消封存（:w 儲存）`,
        ),
    )
  }

  /** Copies the lines to the clipboard as spreadsheet text, and keeps them. */
  function copyLines(ids: Array<string>, clipboard?: DataTransfer) {
    const picked = linesOf(ids)
    if (picked.length === 0) return
    yanked.current = picked
    const text = toTsv(partyCells(picked, latest.current, budgets, minorUnits))
    copiedText.current = text
    say(`已複製 ${picked.length} 列`)
    if (clipboard) clipboard.setData('text/plain', text)
    else
      navigator.clipboard
        .writeText(text)
        .catch(() => say('無法寫入剪貼簿', 'error'))
  }

  /** New lines after the cursor's, each with its kind; the cursor on the first. */
  function insertLines(made: Array<PartyRow>) {
    let next = latest.current
    const by = rowIndexOf(current)
    let at = next.length === 0 ? 0 : by < 0 ? next.length : by + 1
    for (const r of made) {
      const i = insertIndex(next, r.kind, at)
      next = next.toSpliced(i, 0, r)
      at = i + 1
    }
    change(next)
    setTicked(new Set())
    const first = lineIndex(next, made[0]?.id ?? '')
    if (first >= 0) setCursor((c) => ({ ...c, row: first }))
  }

  /** New groups with the same members as the groups among the lines (Ctrl-D, the page's own paste). */
  function copyGroups(from: Array<PartyRow>): number {
    const made: Array<PartyRow> = []
    for (const g of from) {
      if (g.kind !== 'group' || g.deleted) continue
      made.push(copyGroup(g, [...latest.current, ...made], crypto.randomUUID()))
    }
    if (made.length === 0) {
      say('只有群組能複製成新的一列（成員相同的新群組）', 'error')
      return 0
    }
    insertLines(made)
    say(`已複製成 ${made.length} 個新的群組，改個名字吧（u 可以復原）`)
    return made.length
  }

  function duplicateLines(ids: Array<string>) {
    copyGroups(linesOf(ids))
  }

  /**
   * Pastes spreadsheet lines as new friends and groups after the cursor's
   * line (`partiesFromCells`); the page's own copy pastes the lines
   * themselves (groups as new groups of the same members).
   */
  function pasteText(text: string) {
    if (text === copiedText.current && yanked.current.length > 0) return paste()
    const { rows: made, problems: bad } = partiesFromCells(
      parseTsv(text),
      latest.current,
      budgets,
      (kind) => newPartyRow(crypto.randomUUID(), kind),
    )
    const note = bad.length
      ? `；第 ${bad.map((b) => b.line).join('、')} 行沒有貼上（${bad[0].message}）`
      : ''
    if (made.length === 0)
      return say(
        bad.length ? `沒有貼上${note.slice(1)}` : '剪貼簿裡沒有朋友或群組',
        'error',
      )
    insertLines(made)
    say(
      `已貼上 ${made.length} 列${note}（u 可以復原）`,
      bad.length ? 'error' : 'info',
    )
  }

  /** The lines copied here, pasted again. */
  function paste() {
    if (yanked.current.length === 0)
      return tell(
        '還沒有複製任何一列：在一行上按右鍵複製',
        '還沒有複製任何一列：先勾選或在一行上按右鍵複製',
      )
    copyGroups(yanked.current)
  }

  /** 貼上 from the menu: the clipboard when it may be read, else the lines copied here. */
  async function pasteFromMenu() {
    try {
      pasteText(await navigator.clipboard.readText())
    } catch {
      paste()
    }
  }

  /** `x`: archive a group or take it out of the archive. */
  function toggleArchived(row: Line | undefined) {
    if (!row) return
    const reason = locked(row, 'archived')
    if (reason) return say(reason, 'error')
    patchRow(row.id, { archived: !row.archived })
    say(
      row.archived
        ? `「${row.name}」會取消封存（:w 儲存）`
        : `「${row.name}」會封存：往來帳戶關閉、分帳不能再改（:w 儲存；要先結清）`,
    )
  }

  /** `gx` / :open: the friend's or group's expenses. */
  function openPage(row: Line | undefined) {
    if (!row) return
    // A group's invite: its expenses to read before answering (ADR-220).
    if (groupInviteOf(row))
      return void navigate({
        to: '/groups/$groupId',
        params: { groupId: row.id },
      })
    if (row.kind === 'request')
      return say('朋友邀請還沒有分帳；接受後才有', 'error')
    if (!row.base) return say('先 :w 儲存，才能打開它的分帳', 'error')
    if (row.kind === 'group')
      return void navigate({
        to: '/groups/$groupId',
        params: { groupId: row.id },
      })
    if (!hasFriendPage(row))
      return say(
        row.ref
          ? `${row.name} 只是群組的成員：在群組的分帳看他；類型改成朋友（:w 儲存）就能直接分帳`
          : '先 :w 儲存，才能打開它的分帳',
        'error',
      )
    void navigate({
      to: '/friends/$friendId',
      params: { friendId: rowIdOf(row.id) },
    })
  }

  // ---------- member lines (ADR-193)

  /** Why a line's cell cannot be edited: a member line's, or a row's. */
  function locked(row: Line, col: PartyColumn): string | null {
    return row.ref ? memberLineLocked(row, col) : lockedReason(row, col)
  }

  /** `za`, `zo`, `zc`: a group's members shown as lines under it, or folded away. */
  function fold(how: 'toggle' | 'open' | 'close', line = current) {
    if (!line) return
    const gid = line.ref
      ? line.ref.group
      : line.kind === 'group'
        ? line.id
        : null
    if (!gid) return say('游標移到群組上，za 展開或收合它的成員', 'error')
    const was = shownGroups.has(gid)
    const want = how === 'toggle' ? !was : how === 'open'
    if (want === was) return
    const next = new Set(shownGroups)
    if (want) next.add(gid)
    else next.delete(gid)
    setShownGroups(next)
    // Folding from a member line leaves the cursor on the group's.
    const at = lineIndex(latest.current, want ? line.id : gid, next)
    setCursor((c) => ({ ...c, row: Math.max(0, at) }))
  }

  /** `zR` and `zM`: every group unfolded, or all folded. */
  function foldAll(on: boolean) {
    const at = current ? (current.ref ? current.ref.group : current.id) : ''
    const next: ReadonlySet<string> = on
      ? new Set(rows.filter((r) => r.kind === 'group').map((r) => r.id))
      : new Set()
    setShownGroups(next)
    setCursor((c) => ({
      ...c,
      row: Math.max(0, lineIndex(latest.current, at, next)),
    }))
  }

  /** `o` on a member line: the group's 成員 picker, to add someone. */
  function addMembersTo(groupId: string) {
    const g = latest.current.find((r) => r.id === groupId)
    if (!g) return
    const reason = lockedReason(g, 'members')
    if (reason) return say(reason, 'error')
    setCursor({
      row: Math.max(0, lineIndex(latest.current, groupId)),
      col: columns.indexOf('members'),
    })
    openMembers(g)
  }

  /** A member made a friend, or only a member again (the 類型 of a member line). */
  function setMemberKind(line: Line, kind: PartyKind) {
    const p = memberKindPatch(line, kindLabels[kind])
    if (typeof p === 'string') return say(p, 'error')
    if (!p.kind) return
    patchRow(line.id, p)
    say(
      p.kind === 'friend'
        ? `${line.name} 會成為你的朋友，出現在朋友裡，可以直接分帳；還是同一個人（:w 儲存）`
        : `${line.name} 會改回只是群組的成員，不在朋友裡（:w 儲存）`,
    )
  }

  // ---------- cells

  function startInsertAt(index: number, colIndex: number, clear = false) {
    const now = latest.current
    const row = linesFor(now).at(index)
    const col = columns[colIndex]
    if (!row)
      return tell(
        '還沒有朋友或群組，按 o 新增',
        '還沒有朋友或群組，按「新增朋友」',
      )
    const reason = locked(row, col)
    if (reason) return say(reason, 'error')
    if (col === 'archived') return toggleArchived(row)
    if (col === 'edit') {
      const blocked = editBlocked(row, me)
      if (blocked) return say(blocked, 'error')
      if (row.kind === 'friend') {
        patchRow(row.id, { allowEdits: !row.allowEdits })
        return say(
          row.allowEdits
            ? `${row.name} 不能再改你記的分帳（:w 儲存）`
            : `${row.name} 可以改你記的分帳；改了會通知你，交易標記待確認（:w 儲存）`,
        )
      }
      setEdit('')
      setPick(0)
      setNavigated(false)
      setMode('insert')
      return
    }
    if (col === 'members') return openMembers(row)
    setEdit(clear || col === 'budget' ? '' : partyCellText(row, col, now))
    setPick(0)
    setNavigated(false)
    setMode('insert')
  }

  /** Why a cell cannot be edited, or null (a click in standard mode only says it). */
  function cellBlocked(row: Line, col: PartyColumn): string | null {
    return locked(row, col) ?? (col === 'edit' ? editBlocked(row, me) : null)
  }

  /** A yes/no cell, changed by a click rather than typed: 封存, a friend's 可修改. */
  function isTick(row: Line, col: PartyColumn): boolean {
    if (row.ref) return false
    return col === 'archived' || (col === 'edit' && row.kind !== 'group')
  }

  /**
   * The members picker (ADR-120): the members as chips with a field after
   * them; typing finds friends not in the group (or offers a new one of
   * that name), Enter adds the highlighted one, Backspace on an empty field
   * takes the last member off, Tab or Esc applies, Ctrl-c leaves it as it
   * was.
   */
  function openMembers(row: PartyRow) {
    setPicker({ members: [...row.members], added: [] })
    setEdit('')
    setPick(0)
    setNavigated(false)
    setMode('insert')
    say(
      '輸入名字找朋友，Enter 加入；沒有這個人就會新增；Backspace 拿掉最後一位；Tab 或 Esc 完成',
    )
  }

  function memberChoicesNow(): ReturnType<typeof memberOptions> {
    if (!picker || !current) return []
    return memberOptions(rows, current, picker, edit)
  }

  function addMember(index: number) {
    const options = memberChoicesNow()
    const option = options.at(index)
    if (!picker || !option) return
    setPicker(takeMember(picker, option, () => crypto.randomUUID()))
    setEdit('')
    setPick(0)
    setNavigated(false)
  }

  function removeMember(id: string) {
    if (!picker || !current) return
    const next = dropMember(picker, current, id, rows)
    if (typeof next === 'string') return say(next, 'error')
    setPicker(next)
    setMessage(null)
  }

  /** Applies the picker to the group; false while it cannot be (no members). */
  function applyMembers(): boolean {
    if (!picker || !current) return true
    const next = applyMemberPick(rows, current.id, picker)
    if (typeof next === 'string') {
      say(next, 'error')
      return false
    }
    if (JSON.stringify(next) !== JSON.stringify(rows)) {
      change(next)
      clearProblem(current.id)
    }
    setPicker(null)
    setEdit('')
    const added = picker.added.filter((a) => picker.members.includes(a.id))
    say(
      added.length > 0
        ? `已加入新朋友 ${added.map((a) => a.name).join('、')}（:w 和群組一起儲存）`
        : '',
    )
    if (added.length === 0) setMessage(null)
    return true
  }

  function runMembers(k: Key): boolean {
    const options = memberChoicesNow()
    // Enter takes the highlighted option once something is typed or picked.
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
        if (choosing) addMember(Math.min(pick, options.length - 1))
        else if (edit.trim() !== '') say('沒有符合的朋友', 'error')
        else if (applyMembers()) setMode('normal')
        return true
      case '<Tab>':
      case '<S-Tab>':
      case '<Esc>':
        if (applyMembers()) setMode('normal')
        return true
      case '<C-c>':
        setPicker(null)
        setEdit('')
        setMode('normal')
        say('已取消編輯成員')
        return true
      case '<BS>':
        if (edit !== '' || !picker) return false
        if (picker.members.length > 0)
          removeMember(picker.members[picker.members.length - 1])
        return true
      case '<C-s>':
      case '<D-s>':
        if (applyMembers()) {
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

  function suggestions(): Array<Suggestion> {
    if (picker) return memberChoicesNow()
    if (mode === 'insert' && current && column === 'edit')
      return rankCell(
        (Object.keys(policyLabels) as Array<EditPolicy>).map((k) => ({
          value: policyLabels[k],
          label: policyLabels[k],
        })),
        edit,
        policyLabels[current.editPolicy],
        (o) => o.value,
      )
    if (mode === 'insert' && currentRow && column === 'becomes') {
      // `@username` is typed; the list is the caller's other placeholders.
      if (edit.trim().startsWith('@')) return []
      return rankCell(
        becomesChoices(currentRow, rows).map((r) => ({
          value: r.name,
          label: r.name,
          hint: '你的朋友：合成一位',
        })),
        edit,
        partyCellText(currentRow, column, rows),
        (o) => o.value,
      )
    }
    if (mode === 'insert' && current && column === 'budget')
      return rankCell(
        budgetOptions(current, budgets).map((b) => ({
          value: b.name,
          label: b.name,
          hint: b.isDefault ? '預設' : undefined,
        })),
        edit,
        budgetText(current, budgets),
        (o) => o.value,
      )
    if (mode !== 'insert' || !current || column !== 'kind') return []
    return rankCell(
      (current.ref ? memberKinds : newKinds).map((k) => ({
        value: kindLabels[k],
        label: kindLabels[k],
      })),
      edit,
      partyCellText(current, column, rows),
      (o) => o.value,
    )
  }

  function chosenText(): string {
    // An emptied 設定為 drops the setting rather than taking the list's first.
    if (column === 'becomes' && !navigated && edit.trim() === '') return ''
    const options = suggestions()
    if (options.length === 0) return edit
    const highlighted = options[Math.min(pick, options.length - 1)].value
    if (navigated) return highlighted
    return options.some((o) => o.value === edit.trim()) ? edit : highlighted
  }

  function takenIndex(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    return options.findIndex((o) => o.value === chosenText())
  }

  function commitCell(text: string): boolean {
    if (!current) return false
    opened.current = null
    if (current.ref && column === 'kind') {
      const kind = memberKinds.find((k) => kindLabels[k] === text.trim())
      if (!kind) {
        say('請從清單選：成員或朋友', 'error')
        return false
      }
      if (kind !== current.kind) setMemberKind(current, kind)
      return true
    }
    const patch =
      column === 'budget'
        ? budgetPatch(current, text, budgets)
        : column === 'becomes'
          ? becomesPatch(currentRow ?? current, text, rows)
          : column === 'edit'
            ? editPatch(text)
            : partyPatch(column, text)
    if (typeof patch === 'string') {
      say(patch, 'error')
      return false
    }
    patchRow(current.id, patch)
    setMessage(null)
    return true
  }

  /** Keeps the cell and goes on; false when what was typed cannot be kept. */
  function finishCell(move: 'stay' | 'next' | 'prev'): boolean {
    if (!current || !commitCell(chosenText())) return false
    if (move === 'stay') {
      setMode('normal')
      return true
    }
    const patch = partyPatch(column, chosenText())
    const row: PartyRow =
      typeof patch === 'string' ? current : { ...current, ...patch }
    let col = cursor.col
    for (;;) {
      col += move === 'next' ? 1 : -1
      if (col < 0 || col >= columns.length) {
        setMode('normal')
        return true
      }
      const c = columns[col]
      // Ticks are not typed in, nor cells that cannot be edited.
      if (!isTick(row, c) && !cellBlocked(row, c)) break
    }
    setCursor((c) => ({ ...c, col }))
    if (columns[col] === 'members') {
      openMembers(row)
      return true
    }
    setEdit(partyCellText(row, columns[col], rows))
    setCaretPoint(null)
    setPick(0)
    setNavigated(false)
    return true
  }

  // ---------- saving

  function messageFor(code: string, fallback: string): string {
    const mine = partyProblemMessage(code, fallback)
    if (mine) return mine
    const known = errorCodeMessage(code)
    return known === '發生未知錯誤' ? fallback : known
  }

  function reportProblems(found: Map<string, PartyProblem>): false {
    setProblems(found)
    let first = lines.findIndex((l) => found.has(rowIdOf(l.id)))
    let p = found.get(rowIdOf(lines[first]?.id ?? ''))
    if (first < 0 && found.size > 0) {
      // A person's problem: their group unfolds to show their line.
      const [id, problem] = [...found][0]
      p = problem
      const g = rows.find((r) => r.kind === 'group' && r.members.includes(id))
      if (g) {
        const unfolded = new Set(shownGroups).add(g.id)
        setShownGroups(unfolded)
        first = lineIndex(rows, id, unfolded)
      }
    }
    // Standard mode saved by itself: the problem stays on its line, the
    // cursor where the user went.
    if (standard) {
      say(
        `${found.size} 列還沒儲存：${p?.message ?? ''}（改好就會儲存）`,
        'error',
      )
      return false
    }
    if (first >= 0) {
      const col = p?.field ? columns.indexOf(p.field) : -1
      setCursor({ row: first, col: col >= 0 ? col : cursor.col })
    }
    say(`${found.size} 列有問題，沒有儲存：${p?.message ?? ''}`, 'error')
    return false
  }

  /**
   * Saves the buffer (:w), after asking about settings of 設定為 not in
   * `confirmed` (ADR-153). Standard mode saves as it goes (ADR-155): it
   * leaves out `except`, the line being typed in, lines with problems (and
   * lines the server refused, until they change), and settings of 設定為
   * not confirmed yet, which it asks about meanwhile; anything changed while
   * the request is out waits for the next save. The batch is all or nothing,
   * so when the server refuses lines the others are sent again once without
   * them.
   */
  async function save(
    except: string | null = null,
    confirmed: ReadonlySet<string> = new Set(),
  ): Promise<boolean> {
    // New lines left blank are not saved, and leave the page (ADR-166);
    // the one being typed in stays.
    const blank = rows.filter((r) => isBlankNewParty(r) && r.id !== except)
    if (blank.length > 0) {
      const kept = rows.filter((r) => !blank.includes(r))
      put(kept)
      setCursor((c) => ({ ...c, row: clamp(c.row, linesFor(kept).length) }))
    }
    const found = new Map<string, PartyProblem>()
    for (const [i, row] of rows.entries()) {
      if (row.id === except || states[i] === 'clean') continue
      if (blank.includes(row)) continue
      const refused =
        standard && rejected.current.get(row.id) === JSON.stringify(row)
          ? problems.get(row.id)
          : undefined
      const p = refused ?? validateParty(row, rows)
      if (p) found.set(row.id, p)
    }
    if (found.size > 0) {
      reportProblems(found)
      if (!standard) return false
    }
    let held = heldWith(
      rows,
      new Set([
        ...found.keys(),
        ...blank.map((r) => r.id),
        ...(except === null ? [] : [except]),
      ]),
    )
    if (
      batchSize(
        toBatch(
          rows.filter((r) => !held.has(r.id)),
          me,
        ),
      ) === 0
    ) {
      if (found.size > 0) return false
      if (!standard) say('沒有需要儲存的變更')
      return true
    }
    const asking = mergesOf(rows).filter(
      (m) => !held.has(m.id) && !confirmed.has(m.id),
    )
    if (asking.length > 0) {
      const ask = {
        ids: asking.map((m) => m.id),
        names: asking.map((m) => m.text),
      }
      if (!standard) {
        setConfirming(ask)
        return false
      }
      // Standard mode asks about these lines now; the others save meanwhile.
      if (!confirming) setConfirming(ask)
      held = heldWith(rows, new Set([...held, ...ask.ids]))
    }
    setSaving(true)
    try {
      for (let attempt = 0; ; attempt++) {
        const sending = rows.filter((r) => !held.has(r.id))
        const body = toBatch(sending, me)
        if (batchSize(body) === 0) return false
        // What was sent, to tell it from what changed while it was out.
        const sent = new Map(
          sending
            .filter((r) => partyStatus(r, me) !== 'clean')
            .map((r) => [r.id, r]),
        )
        const { data, error, response } = await api.POST('/splitting/batch', {
          body,
        })
        if (response.status === 422 && error && 'errors' in error) {
          const fromServer = new Map<string, PartyProblem>()
          for (const p of error.errors)
            fromServer.set(p.id, {
              field: partyProblemColumn(p.field),
              message: messageFor(p.code, p.message),
            })
          if (!standard) return reportProblems(fromServer)
          for (const [id, p] of fromServer) {
            found.set(id, p)
            const row = sent.get(id)
            if (row) rejected.current.set(id, JSON.stringify(row))
          }
          // All or nothing: the other lines go again once, without these.
          if (
            attempt === 0 &&
            [...fromServer.keys()].some((id) => sent.has(id))
          ) {
            held = heldWith(rows, new Set([...held, ...fromServer.keys()]))
            continue
          }
          return reportProblems(found)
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
        const next = partyRows(
          fresh.groups,
          fresh.friends,
          me,
          fresh.requests,
          fresh.invites,
        )
        const friendOfLink = new Map(
          body.invites.map((l) => [l.id, l.friendId]),
        )
        const partyOfLink = new Map(body.shares.map((l) => [l.id, l.partyId]))
        const made = new Map(tokens)
        for (const l of [...data.invites, ...data.shares])
          made.set(l.id, l.token)
        setTokens(made)
        if (standard) {
          // Lines still unsaved (the one typed in, those held, and any
          // changed meanwhile) are laid over what was saved, in the page's
          // order; undo keeps working (rebaseLines).
          const before = latest.current
          const saved = new Map(next.map((r) => [r.id, r]))
          const left = before.flatMap((r) => {
            if (partyStatus(r, me) === 'clean') return []
            if (isBlankNewParty(r) && r.id !== except) return []
            const was = sent.get(r.id)
            if (!was) return [r]
            if (JSON.stringify(was) === JSON.stringify(r)) return []
            const again = changedSince(was, r, saved.get(r.id))
            return again ? [again] : []
          })
          const laid = keepOrder(
            initialRows(next, { version: DRAFT_VERSION, rows: left }),
            before.map((r) => r.id),
          )
          put(laid)
          setProblems(found)
          setCursor((c) => {
            const at = linesFor(before)[c.row]?.id ?? ''
            const i = lineIndex(laid, at)
            return {
              ...c,
              row: i >= 0 ? i : clamp(c.row, linesFor(laid).length),
            }
          })
          setSavedAt(Date.now())
          if (found.size > 0) reportProblems(found)
        } else {
          writeDraft(null)
          history.current = { undo: [], redo: [] }
          put(next)
          setProblems(new Map())
          setCursor((c) => ({ ...c, row: clamp(c.row, linesFor(next).length) }))
        }
        const links =
          (data.invites.length || data.revoked
            ? `，${data.invites.length} 條邀請連結、作廢 ${data.revoked} 條`
            : '') +
          (data.requested || data.accepted || data.declined
            ? `，送出 ${data.requested} 個朋友邀請、接受 ${data.accepted} 個、拒絕或收回 ${data.declined} 個`
            : '') +
          (body.merges.length
            ? `，設定 ${body.merges.length} 位朋友是誰`
            : '') +
          (data.merged ? `，${data.merged} 部分分帳移給了本人` : '')
        // Standard mode says only what is more than the change itself.
        const summary = standard
          ? `已儲存${links}`
          : `已儲存：${data.upserted} 個新增或修改，${data.deleted} 個刪除${links}`
        // The first new link goes to the clipboard at once.
        const first = data.invites.at(0)
        const firstShare = data.shares.at(0)
        if (!first && firstShare) {
          // Not awaited: the clipboard may keep it waiting, and saving with it.
          void copy(
            shareUrl(window.location.origin, firstShare.token),
            partyOfLink.get(firstShare.id) ?? '',
            'share',
          )
          if (data.shares.length > 1)
            say(`${summary}；第一條分享連結已複製，其他的用 :share 複製`)
        } else if (first) {
          void copy(
            inviteUrl(window.location.origin, first.token),
            friendOfLink.get(first.id) ?? '',
            'invite',
          )
          if (data.invites.length > 1)
            say(`${summary}；第一條連結已複製，其他的用 :invite 複製`)
        } else if (!standard || (found.size === 0 && links)) say(summary)
        return true
      }
    } catch {
      say('無法連線至伺服器；變更仍保留在草稿裡', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  /** Asks about the settings of 設定為 waiting; standard mode takes back those not confirmed. */
  function answerConfirm(yes: boolean) {
    const asked = confirming
    setConfirming(null)
    if (!asked) return
    if (yes) {
      tried.current = ''
      void save(
        standard && mode === 'insert' && current ? rowIdOf(current.id) : null,
        new Set(asked.ids),
      )
      return
    }
    gridRef.current?.focus()
    if (!standard) return
    // Not saved, and not asked again: the setting goes, as undo would take it.
    patchRows(asked.ids, (r) => ({ becomes: savedBecomes(r) }))
    say(`沒有設定：${asked.names.join('、')}`)
  }

  function discard() {
    const fresh = partyRows(groups, friends, me, requests, invites)
    writeDraft(null)
    change(fresh)
    setProblems(new Map())
    setCursor((c) => ({ ...c, row: clamp(c.row, linesFor(fresh).length) }))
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
    else if (cmd === 'open') openPage(linesOf(ids).at(0))
    else if (cmd === 'invite') inviteLines(ids)
    else if (cmd === 'uninvite') uninviteLines(ids)
    else if (cmd === 'accept') acceptLines(ids)
    else if (cmd === 'share') shareLines(ids)
    else if (cmd === 'unshare') unshareLines(ids)
    else if (cmd === 'archive' || cmd === 'unarchive')
      archiveLines(ids, cmd === 'archive')
    else if (/^winc(md)? [hjkl]$/.test(cmd)) {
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

    if (p.op) {
      const op = p.op + k
      if (op === 'dd') return done(() => deleteRange(counted))
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
      if (op === 'gx') return done(() => openPage(current))
      if (op === 'za') return done(() => fold('toggle'))
      if (op === 'zo') return done(() => fold('open'))
      if (op === 'zc') return done(() => fold('close'))
      if (op === 'zR') return done(() => foldAll(true))
      if (op === 'zM') return done(() => foldAll(false))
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
      case '<Home>':
        return done(() => moveTo(cursor.row, 0))
      case '$':
      case '<End>':
        return done(() => moveTo(cursor.row, columns.length - 1))
      case 'G':
        return done(() =>
          moveTo(p.count ? count - 1 : lines.length - 1, cursor.col),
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
          if (visual) setMode('normal')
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
    }

    if (visual) {
      const range = selection ?? counted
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
          if (lines.length === 0) return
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
        return done(() => startInsertAt(cursor.row, cursor.col))
      case 'c':
      case 's':
        return done(() => startInsertAt(cursor.row, cursor.col, true))
      case 'o':
        return done(() => openRow(true))
      case 'O':
        return done(() => openRow(false))
      case 'x':
        return done(() => toggleArchived(current))
      case 'u':
        return done(undo)
      case '<C-r>':
        return done(redo)
      case 'y':
      case 'p':
      case 'P':
        return done(() => say('這一頁不複製；新增按 o'))
      case '<Esc>':
        return done(() => setMessage(null))
      default:
        pending.current = { count: '', op: '' }
        return false
    }
  }

  function runInsert(k: Key): boolean {
    if (picker) return runMembers(k)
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
        // A new line left blank stays (ADR-166): Ctrl-c drops it, :w
        // leaves it out.
        opened.current = null
        if (edit.trim() === '' && column === 'name' && current?.name === '') {
          setMode('normal')
          return true
        }
        if (commitCell(chosenText())) setMode('normal')
        return true
      case '<C-c>':
        if (dropOpened()) return true
        setMode('normal')
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (commitCell(chosenText())) {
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

  function tickRange(from: number, to: number, list: Array<Line> = lines) {
    const lo = Math.max(0, Math.min(from, to))
    const hi = Math.min(list.length - 1, Math.max(from, to))
    setTicked(new Set(list.slice(lo, hi + 1).map((r) => r.id)))
  }

  function toggleTick(index: number, list: Array<Line> = lines) {
    const row = list.at(index)
    if (!row) return
    const next = new Set(ticked)
    if (next.has(row.id)) next.delete(row.id)
    else next.add(row.id)
    setTicked(next)
    tickFrom.current = index
  }

  /** Keeps what is typed in the cell (a new line left empty goes); false when it cannot be kept. */
  function leaveCell(): boolean {
    if (mode !== 'insert') return true
    if (dropOpened()) return true
    if (picker ? !applyMembers() : !commitCell(chosenText())) return false
    setMode('normal')
    return true
  }

  /** A click on a cell of the line `id` (at `index` when drawn). */
  function pickCell(index: number, id: string, col: number, click: Click) {
    if (standard) {
      if (!leaveCell()) return
      // Leaving the cell may have moved lines (a new line gone, a kind changed).
      const list = linesFor(latest.current)
      const at = list.findIndex((r) => r.id === id)
      if (at < 0) return
      setCursor({ row: at, col })
      if (click.extend) return tickRange(tickFrom.current, at, list)
      if (click.toggle) return toggleTick(at, list)
      tickFrom.current = at
      // A click edits the cell at once, the caret where it was; a tick
      // changes; cells that cannot be edited only say why.
      const reason = cellBlocked(list[at], columns[col])
      if (reason) return say(reason)
      setCaretPoint({ x: click.x, y: click.y })
      startInsertAt(at, col)
      return
    }
    if (mode === 'insert') {
      if (picker ? !applyMembers() : !commitCell(chosenText())) return
    }
    setMode('normal')
    setCursor({ row: index, col })
    if (click.enter) startInsertAt(index, col)
  }

  /** The cursor to a cell without editing it (a link or a copy button in it). */
  function goTo(index: number, col: number) {
    if (!leaveCell()) return
    setMode('normal')
    setCursor({ row: index, col })
  }

  /** Starts editing the cursor's cell from the keyboard; a character typed starts it. */
  function editHere(first?: string) {
    setCaretPoint(null)
    // Typing does not change a tick.
    if (first !== undefined && current && isTick(current, column)) return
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
          setTicked(new Set(lines.map((r) => r.id)))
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
          moveTo(lines.length - 1, cursor.col)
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
        deleteLines(targetIds())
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

  /** Keys in the members picker in standard mode. */
  function standardPickerKey(e: React.KeyboardEvent): boolean {
    switch (e.key) {
      case 'ArrowDown':
        return runMembers('<Down>')
      case 'ArrowUp':
        return runMembers('<Up>')
      case 'Enter': {
        // Enter adds the friend found; with nothing typed it keeps the
        // members and goes to the line below.
        const options = memberChoicesNow()
        if (edit.trim() !== '' || (navigated && options.length > 0))
          return runMembers('<CR>')
        if (applyMembers()) {
          setMode('normal')
          moveTo(cursor.row + 1, cursor.col)
        }
        return true
      }
      case 'Tab':
        if (applyMembers()) {
          setMode('normal')
          moveTo(cursor.row, cursor.col + (e.shiftKey ? -1 : 1))
        }
        return true
      case 'Escape':
        return runMembers('<C-c>')
      case 'Backspace':
        return edit === '' && runMembers('<BS>')
    }
    return false
  }

  /** Keys in the cell editor in standard mode. */
  function standardEditKey(e: React.KeyboardEvent): boolean {
    const options = suggestions()
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      // Kept, it is saved as soon as the cell is closed.
      if (picker ? applyMembers() : commitCell(chosenText())) {
        tried.current = ''
        setMode('normal')
      }
      return true
    }
    if (ctrl || e.altKey) return false
    if (picker) return standardPickerKey(e)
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
        if (finishCell('stay')) moveTo(cursor.row + 1, cursor.col)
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
    const id = el?.dataset.rowId
    if (!id) return
    if (mode === 'insert' && !leaveCell()) return
    const list = linesFor(latest.current)
    const index = list.findIndex((r) => r.id === id)
    if (index < 0) return
    if (standard) {
      if (!ticked.has(id)) setTicked(new Set())
    } else if (mode === 'visual') {
      // On the selection the menu acts on it; elsewhere on that line alone.
      if (selection && index >= selection.from && index <= selection.to) return
      setMode('normal')
    }
    const col = Number(
      (e.target as HTMLElement).closest<HTMLElement>('[data-col]')?.dataset.col,
    )
    setCursor((c) => ({ row: index, col: Number.isNaN(col) ? c.col : col }))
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
    const one = n === 1 ? chosen[0] : null
    const liveGroups = live.filter((r) => r.kind === 'group')
    const canAccept = live.some((r) => typeof acceptLine(r) !== 'string')
    const canInvite = live.some((r) => {
      const result = inviteLine(r, () => '')
      return typeof result !== 'string' || result === 'copy'
    })
    const canUninvite = live.some((r) => typeof uninviteLine(r) !== 'string')
    const canShare = live.some((r) => {
      const result = shareLine(r, me, () => '')
      return typeof result !== 'string' || result === 'copy'
    })
    const canUnshare = live.some((r) => typeof unshareLine(r) !== 'string')
    const canSet = one !== null && !cellBlocked(one, 'becomes')
    // A member line's person (ADR-193), and a group's members folded or not.
    const member = one?.ref && !one.deleted ? one : null
    const canKind = member !== null && memberKindBlocked(member) === null
    const foldable =
      one && !one.deleted && (one.ref || one.kind === 'group') ? one : null
    const unfolded = foldable
      ? shownGroups.has(foldable.ref ? foldable.ref.group : foldable.id)
      : false
    // A menu action ends a visual selection, as its key would.
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') setMode('normal')
      void run()
    }
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    const count = n > 1 ? ` ${n} 列` : ''
    return (
      <ContextMenuContent
        className="w-60"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (mode !== 'insert' && mode !== 'command')
            gridRef.current?.focus({ preventScroll: true })
        }}
      >
        {one &&
          one.base &&
          (one.kind === 'group' || hasFriendPage(one)) &&
          !one.deleted && (
            <ContextMenuItem onSelect={act(() => openPage(one))}>
              打開分帳{keys('gx')}
            </ContextMenuItem>
          )}
        {foldable && (
          <ContextMenuItem
            onSelect={act(() => fold(unfolded ? 'close' : 'open', foldable))}
          >
            {unfolded ? '收合成員' : '展開成員'}
            {keys('za')}
          </ContextMenuItem>
        )}
        {member && canKind && (
          <ContextMenuItem
            onSelect={act(() =>
              setMemberKind(
                member,
                member.kind === 'friend' ? 'person' : 'friend',
              ),
            )}
          >
            {member.kind === 'friend' ? '改回只是成員' : '設為朋友'}
          </ContextMenuItem>
        )}
        {member ? (
          <ContextMenuItem
            onSelect={act(() => {
              if (leaveCell() && member.ref) addMembersTo(member.ref.group)
            })}
          >
            新增成員{keys('o')}
          </ContextMenuItem>
        ) : (
          <ContextMenuItem
            onSelect={act(() => {
              if (leaveCell()) openRow(true, standard ? 'friend' : undefined)
            })}
          >
            {standard ? '新增朋友' : '新增'}
            {keys('o')}
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={n === 0}
          onSelect={act(() => copyLines(ids))}
        >
          複製{count}
          {keys('', 'Ctrl-C')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={act(pasteFromMenu)}>
          貼上{keys('', 'Ctrl-V')}
        </ContextMenuItem>
        {liveGroups.length > 0 && (
          <ContextMenuItem onSelect={act(() => duplicateLines(ids))}>
            複製成新群組{keys('', 'Ctrl-D')}
          </ContextMenuItem>
        )}
        {(canAccept ||
          canInvite ||
          canUninvite ||
          canShare ||
          canUnshare ||
          canSet ||
          liveGroups.length > 0) && <ContextMenuSeparator />}
        {canAccept && (
          <ContextMenuItem onSelect={act(() => menuCommand('accept'))}>
            接受邀請{count}
            {keys(':accept')}
          </ContextMenuItem>
        )}
        {canInvite && (
          <ContextMenuItem onSelect={act(() => menuCommand('invite'))}>
            {one && tokenOf(one) ? '複製邀請連結' : '產生邀請連結'}
            {count}
            {keys(':invite')}
          </ContextMenuItem>
        )}
        {canUninvite && (
          <ContextMenuItem onSelect={act(() => menuCommand('uninvite'))}>
            作廢邀請連結{count}
            {keys(':uninvite')}
          </ContextMenuItem>
        )}
        {canShare && (
          <ContextMenuItem onSelect={act(() => menuCommand('share'))}>
            {one && shareTokenOf(one) ? '複製分享連結' : '分享'}
            {count}
            {keys(':share')}
          </ContextMenuItem>
        )}
        {canUnshare && (
          <ContextMenuItem onSelect={act(() => menuCommand('unshare'))}>
            停止分享{count}
            {keys(':unshare')}
          </ContextMenuItem>
        )}
        {canSet && (
          <ContextMenuItem
            onSelect={act(() => {
              setCaretPoint(null)
              startInsertAt(cursor.row, columns.indexOf('becomes'))
              setCursor((c) => ({ ...c, col: columns.indexOf('becomes') }))
            })}
          >
            設定為…
          </ContextMenuItem>
        )}
        {liveGroups.length > 0 &&
          (liveGroups.every((r) => r.archived) ? (
            <ContextMenuItem onSelect={act(() => menuCommand('unarchive'))}>
              取消封存{count}
              {keys(':unarchive')}
            </ContextMenuItem>
          ) : (
            <ContextMenuItem onSelect={act(() => menuCommand('archive'))}>
              封存{count}
              {keys('x', ':archive')}
            </ContextMenuItem>
          ))}
        {n > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant={live.length === 0 ? 'default' : 'destructive'}
              onSelect={act(() => deleteLines(ids))}
            >
              {live.length === 0
                ? '取消刪除'
                : chosen.every((r) => r.kind === 'request')
                  ? '拒絕或收回'
                  : '刪除'}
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
  const problem = current ? problems.get(current.id) : undefined
  const line =
    mode === 'command'
      ? null
      : (message ??
        (problem
          ? { text: words(problem.message), tone: 'error' as const }
          : null))

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          addLabel="新增朋友"
          onAdd={() => {
            if (leaveCell()) openRow(true, 'friend')
          }}
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="列"
          actions={[
            { label: '複製', run: () => copyLines(targetIds()) },
            ...(linesOf(targetIds()).some(
              (r) => r.kind === 'group' && !r.deleted,
            )
              ? [
                  {
                    label: '封存',
                    run: () => archiveLines(targetIds(), true),
                  },
                ]
              : []),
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
        aria-rowcount={lines.length}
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
                          lines.length > 0 && ticked.size === lines.length
                            ? true
                            : ticked.size > 0
                              ? 'indeterminate'
                              : false
                        }
                        onMouseDown={(e) => {
                          e.preventDefault()
                          if (e.button !== 0) return
                          setTicked(
                            ticked.size === lines.length
                              ? new Set()
                              : new Set(lines.map((r) => r.id)),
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
                        rightColumns.has(c) && 'justify-end',
                        c === 'archived' && 'justify-center',
                      )}
                    >
                      {partyLabels[c]}
                    </span>
                  ))}
                </div>

                {lines.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    還沒有朋友或群組。
                    {standard ? (
                      '按「新增朋友」'
                    ) : (
                      <>
                        按{' '}
                        <kbd className="font-mono text-foreground">o</kbd>{' '}
                      </>
                    )}
                    輸入朋友的名字；類型改成「群組」就是一起出遊或同住的群組。
                  </p>
                )}

                <div
                  style={{ height: lines.length * ROW_HEIGHT }}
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

                  {lines.map((row, index) => (
                    <PartyLine
                      key={row.id}
                      row={row}
                      rows={rows}
                      index={index}
                      layout={layout}
                      state={partyStatus(row, me)}
                      problem={problems.get(rowIdOf(row.id))}
                      minorUnits={minorUnits}
                      budgetName={row.ref ? '' : budgetText(row, budgets)}
                      first={
                        index > 0 &&
                        sectionOf(lines[index - 1]) !== sectionOf(row)
                      }
                      guides={guides[index]}
                      memberBalance={
                        row.ref ? memberBalance(rows, row.ref) : null
                      }
                      fold={
                        row.kind === 'group' && !row.ref
                          ? {
                              open: shownGroups.has(row.id),
                              onToggle: () => {
                                if (leaveCell()) fold('toggle', row)
                              },
                            }
                          : null
                      }
                      canCopy={tokenOf(row) !== null}
                      onCopy={() => void copyInvite(row)}
                      canCopyShare={shareTokenOf(row) !== null}
                      onCopyShare={() => void copyShare(row)}
                      copiedInvite={
                        copied?.id === row.id && copied.what === 'invite'
                          ? copied.at
                          : 0
                      }
                      copiedShare={
                        copied?.id === row.id && copied.what === 'share'
                          ? copied.at
                          : 0
                      }
                      words={words}
                      ticked={standard ? ticked.has(row.id) : null}
                      onTick={(shift) => {
                        if (!leaveCell()) return
                        const list = linesFor(latest.current)
                        const at = list.findIndex((r) => r.id === row.id)
                        if (at < 0) return
                        if (shift) tickRange(tickFrom.current, at, list)
                        else toggleTick(at, list)
                      }}
                      onPick={(col, click) =>
                        pickCell(index, row.id, col, click)
                      }
                      onGo={(col) => goTo(index, col)}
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
                        label={
                          picker ? '找朋友或輸入新名字' : partyLabels[column]
                        }
                        enterHint={picker ? 'Enter 完成' : undefined}
                        width={layout.widths[column]}
                        options={feed.waiting ? [] : options}
                        pick={
                          picker
                            ? options.length > 0 &&
                              (edit.trim() !== '' || navigated)
                              ? Math.min(pick, options.length - 1)
                              : -1
                            : takenIndex(options)
                        }
                        caretPoint={caretPoint}
                        chips={
                          picker
                            ? picker.members.map((id) => (
                                <MemberChip
                                  key={id}
                                  name={memberName(
                                    rows,
                                    current,
                                    id,
                                    picker.added,
                                  )}
                                  locked={memberLocked(current, id, rows)}
                                  pending={memberPending(current, id)}
                                  onRemove={() => removeMember(id)}
                                  // The text typed after them is the next one.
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
                              setEdit(
                                eraseBeforeCaret(inputRef.current, edit, n),
                              ),
                            )
                          if (e.nativeEvent.isComposing) return
                          if (standardEditKey(e)) e.preventDefault()
                        }}
                        onChoose={(i) => {
                          if (picker) return addMember(i)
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

      <ConfirmDialog
        open={confirming !== null}
        title="設定朋友是誰"
        description={
          <>
            這些朋友的分帳會移給設定的人：已經是朋友的直接移過去，還不是的先送朋友邀請，群組裡的位置在對方加入群組後移過去。移過去的不能復原。
            <span className="mt-2 block font-mono text-foreground">
              {confirming?.names.join('、')}
            </span>
          </>
        }
        confirmLabel="儲存"
        pending={saving}
        onConfirm={() => answerConfirm(true)}
        onClose={() => answerConfirm(false)}
      />

      <KeyHelp
        standard={standard}
        extra={splittingStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={splittingKeys}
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
              ? `已選 ${selection.to - selection.from + 1} 列 · d 刪除 · Esc 取消`
              : standard
                ? '點格子編輯 · Enter 下一列 · Tab 下一格 · 右鍵更多動作（邀請、分享、封存）· : 指令 · 改完自動儲存'
                : 'hjkl 移動 · gx 打開分帳 · i 編輯 · o 新增 · x 封存 · :w 儲存 · ? 快捷鍵'}
          </span>
        )}
      </div>
    </div>
  )
}

function balanceOfRow(row: PartyRow): number {
  return balanceOf(row)
}

function PartyLine({
  row,
  rows,
  index,
  layout,
  state,
  problem,
  minorUnits,
  budgetName,
  first,
  memberBalance: inGroup,
  guides,
  fold,
  canCopy,
  onCopy,
  canCopyShare,
  onCopyShare,
  copiedInvite,
  copiedShare,
  words,
  ticked,
  onTick,
  onPick,
  onGo,
}: {
  /** The line: a row, or a member line (`ref`) showing its person. */
  row: Line
  rows: Array<PartyRow>
  index: number
  layout: Layout
  state: PartyStatus
  problem: PartyProblem | undefined
  minorUnits: number
  /** The 帳本 cell: the budget the line is recorded in. */
  budgetName: string
  /** The first line of its kind after the other kind's: a rule above it. */
  first: boolean
  /** A member line's balance in its group (ADR-193); null for other lines. */
  memberBalance: number | null
  /** The tree lines tying a group's member lines to it (`memberGuides`). */
  guides: Array<TreeGuide>
  /** A group's arrow that shows or hides its members' lines (za); null for others. */
  fold: { open: boolean; onToggle: () => void } | null
  /** Whether the line's claim link can be copied. */
  canCopy: boolean
  onCopy: () => void
  /** Whether the line's share link can be copied. */
  canCopyShare: boolean
  onCopyShare: () => void
  /** When the line's links were last copied (0: not just now), for the buttons. */
  copiedInvite: number
  copiedShare: number
  /** Hints in the editing mode's words. */
  words: (text: string) => string
  /** Standard mode's tick box: whether it is ticked; null in Vim mode. */
  ticked: boolean | null
  onTick: (shift: boolean) => void
  onPick: (col: number, click: Click) => void
  /** The cursor to the cell, not editing it (a link or a button in it). */
  onGo: (col: number) => void
}) {
  const marker = problem
    ? '!'
    : { clean: '', new: '+', changed: '~', deleted: '-' }[state]
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  const muted = 'text-muted-foreground'
  const balance = balanceOfRow(row)

  /** A member line's cells (ADR-193): the person, in this group. */
  function memberContent(c: PartyColumn, col: number): React.ReactNode {
    const bad = problem?.field === c && 'text-destructive'
    const owed = inGroup ?? 0
    const group = row.ref && rows.find((r) => r.id === row.ref?.group)
    const kept =
      group && row.ref ? memberLocked(group, row.ref.user, rows) : null
    const invited = !!group && !!row.ref && memberPending(group, row.ref.user)
    switch (c) {
      case 'name':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'relative pl-7', bad)}
          >
            <TreeLines guides={guides} origin={GROUP_ARROW} />
            <span
              className={cn(
                'truncate',
                invited && 'rounded-sm bg-muted px-1.5 text-muted-foreground',
              )}
            >
              {row.name}
            </span>
            {kept && (
              <span title={kept} className="ml-1 flex shrink-0 items-center">
                <LockIcon
                  aria-label="有分帳，不能移除"
                  className="size-3 text-muted-foreground"
                />
              </span>
            )}
            {hasFriendPage(row) && (
              <Link
                to="/friends/$friendId"
                params={{ friendId: rowIdOf(row.id) }}
                tabIndex={-1}
                aria-label={`打開和「${row.name}」的分帳`}
                title={words('打開分帳（gx）')}
                className="ml-auto flex shrink-0 items-center gap-0.5 pl-2 text-xs text-muted-foreground opacity-60 group-hover/row:opacity-100 hover:text-kraft"
                onMouseDown={(e) => {
                  e.stopPropagation()
                  if (e.button === 0) onGo(col)
                }}
              >
                分帳
                <ArrowUpRightIcon className="size-3.5" />
              </Link>
            )}
          </span>
        )
      case 'kind':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, row.kind === 'person' && muted, bad)}
          >
            <Hinted
              hint={words(
                row.kind === 'friend'
                  ? `${row.name} 是你的朋友，也在朋友裡；改成「成員」就只留在群組（i 從清單改）`
                  : `${row.name} 只是群組的成員；改成「朋友」就能直接分帳，還是同一個人（i 從清單改）`,
              )}
            >
              <span>{kindLabels[row.kind]}</span>
            </Hinted>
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
              owed > 0 ? 'text-positive' : owed < 0 ? 'amount-negative' : muted,
            )}
          >
            <Hinted
              hint={
                owed > 0
                  ? `群組欠 ${row.name} ${formatAmount(owed, minorUnits)}`
                  : owed < 0
                    ? `${row.name} 欠群組 ${formatAmount(-owed, minorUnits)}`
                    : `${row.name} 在群組裡已結清`
              }
            >
              <span className="truncate">{formatAmount(owed, minorUnits)}</span>
            </Hinted>
          </span>
        )
      case 'invite':
        if (!invited) return content(c, col)
        return (
          <span key={c} data-col={col} className={cn(cell, muted, bad)}>
            <Hinted hint={`等 ${row.name} 在分帳頁接受群組邀請`}>
              <span className="truncate">邀請中</span>
            </Hinted>
          </span>
        )
      case 'becomes':
        return content(c, col)
      default:
        return <span key={c} data-col={col} className={cell} />
    }
  }

  function content(c: PartyColumn, col: number): React.ReactNode {
    const bad = problem?.field === c && 'text-destructive'
    switch (c) {
      case 'name':
        return (
          <span key={c} data-col={col} className={cn(cell, 'relative', bad)}>
            <TreeLines guides={guides} origin={GROUP_ARROW} />
            {fold && (
              // The mouse's za: the members as lines under the group.
              <button
                type="button"
                tabIndex={-1}
                aria-label={fold.open ? '收合成員' : '展開成員'}
                aria-expanded={fold.open}
                title={words(fold.open ? '收合成員（za）' : '展開成員（za）')}
                className="-ml-1 mr-1 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (e.button === 0) fold.onToggle()
                }}
              >
                {fold.open ? (
                  <ChevronDownIcon className="size-3.5" />
                ) : (
                  <ChevronRightIcon className="size-3.5" />
                )}
              </button>
            )}
            <span className="truncate">{row.name}</span>
            {requestOf(row) && (
              <span className="ml-2 shrink-0 font-mono text-xs text-muted-foreground">
                @{requestOf(row)?.username}
              </span>
            )}
            {groupInviteOf(row) && (
              <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                群組邀請
              </span>
            )}
            {askedUsername(row) !== null && (
              <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                朋友邀請
              </span>
            )}
            {registered(row) && (
              <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                有帳號
              </span>
            )}
            {/* The mouse's way to the expenses, as gx is the keyboard's. */}
            {row.base &&
              (row.kind !== 'request' || groupInviteOf(row)) &&
              !row.deleted && (
                <Link
                  {...(row.kind === 'friend'
                    ? { to: '/friends/$friendId', params: { friendId: row.id } }
                    : { to: '/groups/$groupId', params: { groupId: row.id } })}
                  tabIndex={-1}
                  aria-label={`打開「${row.name}」的分帳`}
                  title={words('打開分帳（gx）')}
                  className="ml-auto flex shrink-0 items-center gap-0.5 pl-2 text-xs text-muted-foreground opacity-60 group-hover/row:opacity-100 hover:text-kraft"
                  onMouseDown={(e) => {
                    // The cursor goes to the line, where Ctrl-o comes back to.
                    e.stopPropagation()
                    if (e.button === 0) onGo(col)
                  }}
                >
                  分帳
                  <ArrowUpRightIcon className="size-3.5" />
                </Link>
              )}
          </span>
        )
      case 'kind':
        return (
          <span key={c} data-col={col} className={cn(cell, muted, bad)}>
            {kindLabels[row.kind]}
          </span>
        )
      case 'members':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'gap-1.5', bad)}
            title={row.kind === 'group' ? membersText(row, rows) : undefined}
          >
            {row.kind === 'group' ? (
              row.members.map((id, i) => (
                <MemberChip
                  key={id}
                  name={memberName(rows, row, id)}
                  // Who expenses keep in the group is shown on their own
                  // line, unfolded (ADR-193); the picker still says it.
                  locked={null}
                  pending={memberPending(row, id)}
                  comma={i < row.members.length - 1}
                />
              ))
            ) : (
              <span className={muted}>—</span>
            )}
          </span>
        )
      case 'budget':
        return (
          <span key={c} data-col={col} className={cn(cell, bad)}>
            <span
              className={cn(
                'truncate',
                (budgetName === '—' || !row.budgetId) && muted,
              )}
            >
              {budgetName}
            </span>
          </span>
        )
      case 'count':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(
              cell,
              'justify-end font-mono text-xs tabular-nums',
              muted,
            )}
          >
            {row.base && (row.kind !== 'request' || groupInviteOf(row))
              ? expenseCount(row)
              : ''}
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
              !row.base || row.deleted || row.kind === 'request'
                ? muted
                : balance > 0
                  ? 'text-positive'
                  : balance < 0
                    ? 'amount-negative'
                    : muted,
            )}
          >
            <Hinted
              hint={row.base ? words(partyBalanceHint(row, minorUnits)) : ''}
            >
              <span className="truncate">
                {row.base ? partyBalanceText(row, minorUnits) : ''}
              </span>
            </Hinted>
          </span>
        )
      case 'invite':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'gap-2', muted, bad)}
          >
            {/* An open link is its copy button, as on the users page; the
                mouse's way to copy, as :invite is the keyboard's. */}
            {canCopy && !row.deleted ? (
              <CopyButton
                title={words(inviteHint(row))}
                label="複製連結"
                align="start"
                copied={copiedInvite}
                onCopy={() => {
                  onGo(col)
                  onCopy()
                }}
              />
            ) : (
              <Hinted hint={words(inviteHint(row))}>
                <span className="truncate">{inviteText(row)}</span>
              </Hinted>
            )}
          </span>
        )
      case 'becomes': {
        const text = becomesText(row, rows)
        const target = (
          row.base as { becomes?: PlaceholderTarget | null } | null
        )?.becomes
        const waiting =
          !!target && (target.waitingFriend || target.waitingGroups.length > 0)
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'gap-1.5', text === '—' && muted, bad)}
          >
            <Hinted hint={words(becomesHint(row, rows))}>
              <span className="truncate">{text}</span>
            </Hinted>
            {waiting && text !== '' && (
              <span className="shrink-0 text-xs text-muted-foreground">
                等待中
              </span>
            )}
          </span>
        )
      }
      case 'share':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'gap-2', muted, bad)}
          >
            {/* An open link is its copy button; :share is the keyboard's way. */}
            {canCopyShare && !row.deleted ? (
              <CopyButton
                title="唯讀的分享連結；:share 或按這裡複製，:unshare 停止分享"
                label="複製連結"
                align="start"
                copied={copiedShare}
                onCopy={() => {
                  onGo(col)
                  onCopyShare()
                }}
              />
            ) : (
              <span className="truncate">{shareText(row)}</span>
            )}
          </span>
        )
      case 'edit':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(
              cell,
              bad,
              row.kind !== 'group' && !row.allowEdits && muted,
            )}
          >
            <Hinted hint={words(editHint(row))}>
              <span className="truncate">{editText(row)}</span>
            </Hinted>
          </span>
        )
      case 'archived':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'justify-center', muted, bad)}
          >
            {row.kind !== 'group' ? (
              '—'
            ) : row.archived ? (
              <CheckIcon
                className="size-4 text-foreground"
                aria-label="已封存"
              />
            ) : (
              ''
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
        'group/row absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
        first && 'border-t border-t-rule',
        row.deleted && 'text-muted-foreground line-through',
        row.archived && !row.deleted && 'text-muted-foreground',
        ticked && 'bg-kraft/15',
        ticked !== null && 'cursor-text',
        row.ref && !ticked && 'bg-muted/20',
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
        title={problem ? words(problem.message) : undefined}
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
      {partyColumns.map((c, col) =>
        row.ref ? memberContent(c, col) : content(c, col),
      )}
    </div>
  )
}

/**
 * A group's member as the 成員 cell shows them, in normal mode and in the
 * picker alike (ADR-120): their name as plain text, a lock when expenses
 * keep them in the group, in the picker a button to take them off, and a
 * comma before the next.
 */
function MemberChip({
  name,
  locked,
  onRemove,
  comma,
  pending,
}: {
  name: string
  locked: string | null
  onRemove?: () => void
  comma?: boolean
  /** Invited and not accepted yet (M15): greyed. */
  pending?: boolean
}) {
  return (
    <span
      title={locked ?? (pending ? `${name} 還沒接受群組邀請` : undefined)}
      className="flex h-6 shrink-0 items-center gap-1 text-sm text-foreground"
    >
      <span
        className={cn(
          pending && 'rounded-sm bg-muted px-1.5 text-muted-foreground',
        )}
      >
        {name}
      </span>
      {locked ? (
        <LockIcon
          aria-label="有分帳，不能移除"
          className="size-3 text-muted-foreground"
        />
      ) : (
        onRemove && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`移除${name}`}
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

/** A cell's short text with the rest of what it means in a tooltip. */
function Hinted({
  hint,
  children,
}: {
  hint: string
  children: React.ReactElement
}) {
  if (!hint) return children
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={6}
        className="max-w-72 py-2 leading-relaxed"
      >
        {hint}
      </TooltipContent>
    </Tooltip>
  )
}
