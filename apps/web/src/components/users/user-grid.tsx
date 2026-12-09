import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  KeyRoundIcon,
  LinkIcon,
  MailIcon,
  PlugIcon,
  PlusIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CommandLine } from '#/components/command-line'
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
import { oidcLinkUrl } from '#/lib/auth'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import { rankCell } from '#/lib/register'
import { plainWords } from '#/lib/standard'
import {
  approveCommand,
  deleteBlocked,
  groupOf,
  isLink,
  isOAuthLine,
  linkUrl,
  lockedReason,
  loginText,
  mcpCommand,
  newJoinRow,
  newResetRow,
  newTokenLine,
  noPasswords,
  ownLines,
  passwordLabels,
  passwordProblem,
  profileChange,
  rebaseUserLines,
  roleLabels,
  settingCommand,
  settingsText,
  toBatch,
  tokenAccessText,
  tokenBatch,
  tokenChanged,
  tokenLines,
  tokenProblem,
  tokenUsedText,
  unlinkProblem,
  userCellText,
  userColumns,
  userLabels,
  userPatch,
  userProblemColumn,
  userProblemMessages,
  userRows,
  userStatus,
  usernameOf,
  validateUserRow,
  whenText,
} from '#/lib/users'
import { cn } from '#/lib/utils'
import { BrandIcon } from '../brand-icon'
import { CopyButton } from '../copy-button'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, userKeys, userStandard } from '../register/key-help'
import { useKeyFeed } from '../register/use-key-feed'
import type { Key, Keymap } from '#/lib/keymap'
import type {
  AccessToken,
  AccountLine,
  ApprovedEmail,
  InstanceRole,
  InstanceSettings,
  OpenLink,
  OwnGroup,
  OwnLine,
  Passwords,
  TokenLine,
  UserColumn,
  UserProblem,
  UserRow,
  UserRowStatus,
  UserSummary,
  UsersBatch,
} from '#/lib/users'
import type { Suggestion } from '../register/cell-editor'

// The users page (ADR-131, ADR-132, ADR-136): users and open links as one
// grid, edited as the 分帳 page is (ADR-116) and saved with :w. The caller's
// own line is their profile, with their password and sign-in accounts in
// groups folded under it. Drafts are kept locally (ADR-043), never passwords.
// Standard mode (ADR-155) edits the same buffer with clicks and ordinary
// keys, and saves each change as it is made.

const ROW_HEIGHT = 32
const GUTTER = 28
/** Standard mode's gutter: a tick box beside the marker (ADR-155). */
const STANDARD_GUTTER = 52
const widths: Record<UserColumn, number> = {
  name: 160,
  detail: 180,
  role: 110,
  login: 190,
  when: 150,
  active: 56,
}
const stretch: Partial<Record<UserColumn, number>> = { detail: 1 }
/** Where an own line's label and value sit, past the gutter. */
const OWN_INDENT = 20
const OWN_LABEL = 120

interface Layout {
  lefts: Record<UserColumn, number>
  widths: Record<UserColumn, number>
  template: string
  width: number
}

function layoutOf(room: number, gutter: number): Layout {
  const least = userColumns.reduce((sum, c) => sum + widths[c], gutter)
  const extra = Math.max(0, room - least)
  const lefts = {} as Record<UserColumn, number>
  const sized = {} as Record<UserColumn, number>
  let x = gutter
  for (const c of userColumns) {
    sized[c] = widths[c] + Math.floor(extra * (stretch[c] ?? 0))
    lefts[c] = x
    x += sized[c]
  }
  return {
    lefts,
    widths: sized,
    template: `${gutter}px ${userColumns.map((c) => `${sized[c]}px`).join(' ')}`,
    width: x,
  }
}

type Mode = 'normal' | 'visual' | 'insert' | 'command'

export interface Message {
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

const DRAFT_KEY = 'factual:users'
const DRAFT_VERSION = 2

interface Draft {
  version: number
  rows: Array<UserRow>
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

function writeDraft(rows: Array<UserRow> | null): void {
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

/** The saved lines with a draft's changes on top (lines gone since are dropped). */
function initialRows(
  saved: Array<UserRow>,
  draft: Draft | null,
): Array<UserRow> {
  if (!draft) return saved
  const fresh = new Map(saved.map((r) => [r.id, r]))
  const out: Array<UserRow> = []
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
  const users = [...fresh.values()].filter((r) => r.kind === 'user')
  const links = [...fresh.values()].filter((r) => r.kind !== 'user')
  const firstLink = out.findIndex((r) => r.kind !== 'user')
  const at = firstLink < 0 ? out.length : firstLink
  return [...out.slice(0, at), ...users, ...out.slice(at), ...links]
}

/** What the page shows, as loaded. */
export interface UsersData {
  users: Array<UserSummary>
  links: Array<OpenLink>
  /** The caller's sign-in accounts: every provider, and identities. */
  accounts: Array<AccountLine>
  /** Whether the caller has a password. */
  hasPassword: boolean
  /** The instance settings (ADR-131). */
  settings: InstanceSettings
  /** Emails approved to register by signing in (ADR-133). */
  emails: Array<ApprovedEmail>
  /** The caller's personal access tokens (ADR-184). */
  tokens: Array<AccessToken>
}

interface Props {
  me: string
  /** Whether the caller may manage users (otherwise they see only themselves). */
  manage: boolean
  /** Whether the caller may make join links (admins, or members when allowed). */
  invite: boolean
  data: UsersData
  keymap: Keymap
  /** Said first, e.g. that an account was linked. */
  notice: Message | null
  /** Fetches everything again (after :w). */
  reload: () => Promise<UsersData>
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(userKeys)

export function UserGrid({
  me,
  manage,
  invite,
  data,
  keymap,
  notice,
  reload,
}: Props) {
  const [room, setRoom] = useState(0)
  /**
   * Standard mode (ADR-155): a click edits, lines are ticked, a context
   * menu acts on them, and each change is saved as it is made.
   */
  const standard = useStandardMode()
  const gutter = standard ? STANDARD_GUTTER : GUTTER
  const layout = layoutOf(room, gutter)
  const columns = userColumns
  const [loaded, setLoaded] = useState(data)
  const [rows, setRows] = useState<Array<UserRow>>(() =>
    initialRows(userRows(data.users, data.links, data.emails), readDraft()),
  )
  const [cursor, setCursor] = useState(() => ({
    row: Math.max(
      0,
      rows.findIndex((r) => r.id === me),
    ),
    col: 0,
  }))
  /** The cursor on a line under the caller's own line (its index), or null. */
  const [sub, setSub] = useState<number | null>(null)
  /** Whether insert mode edits a password line. */
  const [subEdit, setSubEdit] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<OwnGroup>>(new Set())
  const [passwords, setPasswords] = useState<Passwords>(noPasswords)
  /** Identities marked to be unlinked at :w. */
  const [unlink, setUnlink] = useState<ReadonlySet<string>>(new Set())
  /** The caller's access tokens as edited (ADR-184); never in the draft. */
  const [tokenEdits, setTokenEdits] = useState<Array<TokenLine>>(() =>
    tokenLines(data.tokens),
  )
  /** Tokens made on this page, shown until it is left (only now known). */
  const [secrets, setSecrets] = useState<ReadonlyMap<string, string>>(new Map())
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(
    () =>
      notice ??
      (readDraft() ? { text: '已還原上次未儲存的變更', tone: 'info' } : null),
  )
  const [problems, setProblems] = useState<Map<string, UserProblem>>(new Map())
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [help, setHelp] = useState(false)
  /** The instance settings as `:set` left them (saved with :w). */
  const [settings, setSettings] = useState(data.settings)
  /** The link last copied, for its button to show it (a new `at` each time). */
  const [copied, setCopied] = useState<{ id: string; at: number } | null>(null)
  /** Tokens of links made on this page, for a server without an encryption key. */
  const [tokens, setTokens] = useState<ReadonlyMap<string, string>>(new Map())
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
    undo: Array<Array<UserRow>>
    redo: Array<Array<UserRow>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const opened = useRef<{ id: string; from: typeof cursor } | null>(null)
  /** The line a Shift-click ticks from. */
  const tickFrom = useRef(0)
  /** The changes the last automatic save tried, not tried again unchanged. */
  const tried = useRef('')
  /** The rows as they are now, for a save that ends later. */
  const latest = useRef(rows)

  const states: Array<UserRowStatus> = rows.map(userStatus)
  const typed = passwords.current || passwords.next || passwords.again
  const settingsChanged =
    settings.membersCanInvite !== loaded.settings.membersCanInvite
  const dirty =
    states.filter((s) => s !== 'clean').length +
    (typed ? 1 : 0) +
    unlink.size +
    tokenEdits.filter(tokenChanged).length +
    (settingsChanged ? 1 : 0)
  const current = rows.at(cursor.row)
  const column = columns[cursor.col]
  const own = ownLines(open, loaded.hasPassword, loaded.accounts, tokenEdits)
  const ownLine: OwnLine | null =
    sub !== null && current?.id === me ? (own.at(sub) ?? null) : null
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
    writeDraft(rows.some((r) => userStatus(r) !== 'clean') ? rows : null)
  }, [rows])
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
  // no cell is being typed in. The line being typed in waits, and so do the
  // passwords while one of them is typed (Enter goes on to the next), so a
  // password is not sent half typed. The same changes are not tried twice.
  useEffect(() => {
    if (!standard || saving || mode === 'command') return
    const typing = mode === 'insert' && subEdit
    const except = mode === 'insert' && !subEdit ? (current?.id ?? null) : null
    const waiting = rows.filter(
      (r, i) => states[i] !== 'clean' && r.id !== except,
    )
    const pw = typing || !typed ? null : passwords
    const toks = typing ? [] : tokenEdits.filter(tokenChanged)
    if (
      waiting.length === 0 &&
      !pw &&
      unlink.size === 0 &&
      toks.length === 0 &&
      !settingsChanged
    )
      return
    const signature = JSON.stringify([
      waiting,
      pw,
      [...unlink],
      toks,
      settingsChanged ? settings : null,
    ])
    if (signature === tried.current) return
    tried.current = signature
    void save(passwords, except, typing)
  })

  // ---------- buffer changes

  function change(next: Array<UserRow>) {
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

  function putRow(row: UserRow) {
    const i = rows.findIndex((r) => r.id === row.id)
    if (i < 0 || JSON.stringify(rows[i]) === JSON.stringify(row)) return
    change(rows.with(i, row))
    clearProblems([row.id])
  }

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(rows)
    // Standard mode saved as it went: the step is laid over what is saved
    // (a link revoked since comes back as a new one).
    const back = standard
      ? rebaseUserLines(prev, rows, () => crypto.randomUUID())
      : prev
    if (standard) say('已復原')
    setRows(back)
    setSub(null)
    setCursor((c) => ({ ...c, row: clamp(c.row, back.length) }))
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(rows)
    const forth = standard
      ? rebaseUserLines(next, rows, () => crypto.randomUUID())
      : next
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

  /** The lines of `ids`, in the page's order. */
  function linesOf(ids: Array<string>): Array<UserRow> {
    const set = new Set(ids)
    return rows.filter((r) => set.has(r.id))
  }

  function idsIn({ from, to }: Range): Array<string> {
    return rows.slice(from, to + 1).map((r) => r.id)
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

  function linesUnder(index: number): number {
    return rows[index]?.id === me ? own.length : 0
  }

  /** Moves down `n` lines, through the lines under the caller's own line; the line it ends on. */
  function down(n: number): number {
    let r = cursor.row
    let at = sub
    for (let i = 0; i < n; i++) {
      const under = linesUnder(r)
      if (at === null) {
        if (under > 0) at = 0
        else if (r < rows.length - 1) r++
      } else if (at < under - 1) at++
      else if (r < rows.length - 1) {
        r++
        at = null
      }
    }
    setCursor((c) => ({ ...c, row: r }))
    setSub(at)
    return r
  }

  /** Moves up `n` lines, through the lines under the caller's own line; the line it ends on. */
  function up(n: number): number {
    let r = cursor.row
    let at = sub
    for (let i = 0; i < n; i++) {
      if (at === null) {
        if (r === 0) break
        r--
        const under = linesUnder(r)
        at = under > 0 ? under - 1 : null
      } else if (at > 0) at--
      else at = null
    }
    setCursor((c) => ({ ...c, row: r }))
    setSub(at)
    return r
  }

  /** Opens or closes a group under the caller's line. */
  function toggleGroup(group: OwnGroup, show?: boolean) {
    const next = new Set(open)
    if (show ?? !next.has(group)) next.add(group)
    else next.delete(group)
    setOpen(next)
  }

  /** `za`/`zo`/`zc`: on a group, that group; on the caller's line, all of them. */
  function fold(op: 'za' | 'zo' | 'zc') {
    if (!current || current.id !== me)
      return say('只有自己那一列底下有密碼、第三方帳號和存取權杖', 'error')
    const show = op === 'za' ? undefined : op === 'zo'
    if (ownLine?.kind === 'group') return toggleGroup(ownLine.group, show)
    if (ownLine) {
      // Inside a group: close it, back on its header.
      const group = groupOf(ownLine)
      if (op === 'zo') return
      toggleGroup(group, false)
      setSub(own.findIndex((l) => l.kind === 'group' && l.group === group))
      return
    }
    const all = op === 'za' ? open.size < 3 : op === 'zo'
    setOpen(all ? new Set(['password', 'accounts', 'tokens']) : new Set())
    if (all && op === 'zo') setSub(0)
  }

  /** `o` among the tokens: a new token line, its name open (ADR-184). */
  function addToken() {
    const line = newTokenLine(crypto.randomUUID())
    const next = [...tokenEdits, line]
    const shown = new Set(open).add('tokens')
    setTokenEdits(next)
    setOpen(shown)
    const lines = ownLines(shown, loaded.hasPassword, loaded.accounts, next)
    setCursor((c) => ({
      ...c,
      row: Math.max(
        0,
        rows.findIndex((r) => r.id === me),
      ),
    }))
    setSub(lines.findIndex((l) => l.kind === 'token' && l.token.id === line.id))
    setSubEdit(true)
    setEdit('')
    setCaretPoint(null)
    setMode('insert')
    tell(
      '權杖的名稱：寫它給什麼用，例如 Claude Code；:w 儲存後產生權杖，並複製 Claude Code 的連線指令',
      '權杖的名稱：寫它給什麼用，例如 Claude Code；按 Enter 後產生權杖，並複製 Claude Code 的連線指令',
    )
  }

  /**
   * Takes the token name typed and returns the tokens as they now are; a
   * new token left without a name (or cancelled) goes away again.
   */
  function commitToken(line: TokenLine, cancel = false): Array<TokenLine> {
    setSubEdit(false)
    setMode('normal')
    setEdit('')
    const name = cancel ? line.name : edit
    let next: Array<TokenLine>
    if (!line.base && !name.trim()) {
      next = tokenEdits.filter((t) => t.id !== line.id)
      setSub((s) => (s === null ? s : Math.max(0, s - 1)))
      say('已取消新增')
    } else {
      next = tokenEdits.map((t) => (t.id === line.id ? { ...t, name } : t))
      if (cancel) say('已取消編輯')
    }
    setTokenEdits(next)
    return next
  }

  /** `x` on a token: lets it write, or only read (ADR-185). */
  function toggleWrite(line: TokenLine) {
    if (line.deleted)
      return tell('這個權杖將撤銷；再 dd 取消', '這個權杖將撤銷', 'error')
    const write = !line.write
    setTokenEdits((ts) =>
      ts.map((t) => (t.id === line.id ? { ...t, write } : t)),
    )
    const name = line.name.trim() || '新權杖'
    return tell(
      `${name}：${tokenAccessText(write)}（:w 儲存）`,
      `${name}：${tokenAccessText(write)}`,
    )
  }

  /** `yy` on a token: copies the Claude Code command while the token is known. */
  async function copyToken(line: TokenLine) {
    const token = secrets.get(line.id)
    if (!token)
      return tell(
        line.base
          ? '權杖只在建立時顯示一次；要再給就 dd 撤銷它、o 建一個新的'
          : '先 :w 儲存，權杖才會產生',
        line.base
          ? '權杖只在建立時顯示一次；要再給就撤銷它、建一個新的'
          : '儲存後權杖才會產生',
        'error',
      )
    await copy(mcpCommand(window.location.origin, token), line.id)
  }

  // ---------- line commands

  /** `o`, `:invite`: a join link at the end, its note open. */
  function openInvite(note?: string) {
    if (!invite) return say('只有管理員能邀請新的使用者', 'error')
    const row = newJoinRow(crypto.randomUUID(), note ?? '')
    const next = [...rows, row]
    change(next)
    setSub(null)
    setCursor({ row: next.length - 1, col: columns.indexOf('detail') })
    if (note !== undefined)
      return tell(
        '已加一條邀請連結：:w 儲存後會複製連結，傳給對方',
        '已加一條邀請連結：儲存後會複製連結，傳給對方',
      )
    opened.current = { id: row.id, from: cursor }
    setEdit('')
    setCaretPoint(null)
    setPick(0)
    setNavigated(false)
    setMode('insert')
    tell(
      '邀請連結的備註：寫這是給誰的（可以不填）；:w 儲存後會複製連結',
      '邀請連結的備註：寫這是給誰的（可以不填）；Enter 儲存後會複製連結',
    )
  }

  /** Esc on a new link left as it was takes it away again. */
  function dropOpened(): boolean {
    const o = opened.current
    opened.current = null
    if (!o || !current || current.id !== o.id || edit.trim() !== '')
      return false
    history.current.undo.pop()
    const next = rows.filter((r) => r.id !== o.id)
    setRows(next)
    setCursor({ row: clamp(o.from.row, next.length), col: o.from.col })
    setMode('normal')
    say('已取消新增')
    return true
  }

  /** `:reset`: a link that sets the cursor's user's password. */
  function addReset() {
    if (!manage) return say('只有管理員能產生重設密碼的連結', 'error')
    const target = current?.kind === 'user' ? current : undefined
    if (!target) return say('游標移到要重設密碼的使用者再 :reset', 'error')
    if (target.id === me)
      return tell(
        '自己的密碼在自己這一列底下的「密碼」改（za 展開）',
        '自己的密碼在自己這一列底下的「密碼」改（點箭頭展開）',
        'error',
      )
    const row = newResetRow(crypto.randomUUID(), target.id)
    const next = [...rows, row]
    change(next)
    setSub(null)
    setCursor((c) => ({ ...c, row: next.length - 1 }))
    tell(
      `已加一條重設 ${usernameOf(row, next)} 密碼的連結：:w 儲存後會複製，傳給他自己設新密碼`,
      `已加一條重設 ${usernameOf(row, next)} 密碼的連結：儲存後會複製，傳給他自己設新密碼`,
    )
  }

  // ---------- operations on lines by id (ADR-154): the Vim keys and the
  // standard layer both call these

  /**
   * Revokes links and removes approved emails (new ones simply go); when
   * they are all marked already, the mark comes off. Users are not deleted.
   */
  function deleteLines(ids: Array<string>): boolean {
    const targets = linesOf(ids)
    if (targets.length === 0) return false
    for (const t of targets) {
      const reason = deleteBlocked(t)
      if (reason) {
        tell(
          reason,
          '使用者不能刪除；要讓他不能登入就取消勾選「啟用」',
          'error',
        )
        return false
      }
    }
    const gone = new Set(targets.map((t) => t.id))
    setTicked(new Set())
    if (targets.every((t) => t.deleted)) {
      change(rows.map((r) => (gone.has(r.id) ? { ...r, deleted: false } : r)))
      say(`已取消 ${gone.size} 條連結的作廢標記`)
      return true
    }
    const first = rows.findIndex((r) => gone.has(r.id))
    const next = rows.flatMap((r) =>
      !gone.has(r.id) ? [r] : r.base ? [{ ...r, deleted: true }] : [],
    )
    change(next)
    setCursor((c) => ({ ...c, row: clamp(first, next.length) }))
    tell(
      `已標記作廢 ${targets.length} 條連結（:w 儲存後就不能再用），u 可以復原`,
      `已作廢 ${targets.length} 條，連結不能再用，Ctrl-Z 可以復原`,
    )
    return true
  }

  /** `dd`: links are revoked at :w (new ones go); again takes the mark off. */
  function deleteRange(range: Range) {
    deleteLines(idsIn(range))
  }

  /** `dd` under the caller's line: unlink an account, or clear a password typed. */
  function deleteOwn(line: OwnLine) {
    if (line.kind === 'password') {
      setPasswords((p) => ({ ...p, [line.field]: '' }))
      return say(`已清掉${passwordLabels[line.field]}`)
    }
    if (line.kind === 'group')
      return tell('這一條不能刪；za 收起', '這一條不能刪', 'error')
    if (line.kind === 'token') {
      const t = line.token
      if (!t.base) {
        setTokenEdits((ts) => ts.filter((x) => x.id !== t.id))
        setSub((s) => (s === null ? s : Math.max(0, s - 1)))
        return say('已取消新增')
      }
      setTokenEdits((ts) =>
        ts.map((x) => (x.id === t.id ? { ...x, deleted: !x.deleted } : x)),
      )
      if (t.deleted) return say(`已取消撤銷 ${t.base.name}`)
      return tell(
        `${t.base.name} 會在 :w 時撤銷，用它連線的 Claude 就不能再讀取；再 dd 取消`,
        `已撤銷 ${t.base.name}，用它連線的 Claude 就不能再讀取`,
      )
    }
    const identity = line.account.identity
    if (!identity)
      return say(`還沒連結 ${line.account.name}；i 去連結`, 'error')
    const next = new Set(unlink)
    if (next.has(identity.id)) {
      next.delete(identity.id)
      setUnlink(next)
      return say(`已取消解除 ${line.account.name}`)
    }
    next.add(identity.id)
    setUnlink(next)
    tell(
      `${line.account.name} 會在 :w 時解除連結，之後就不能用它登入；再 dd 取消`,
      `已解除 ${line.account.name}，之後就不能用它登入`,
    )
  }

  /** `x`: disable or enable users. */
  function toggleActive(range: Range) {
    toggleActiveLines(idsIn(range))
  }

  /** Disables the users of `ids`, or enables them when all are disabled. */
  function toggleActiveLines(ids: Array<string>) {
    const targets = linesOf(ids).filter((r) => r.kind === 'user')
    if (targets.length === 0)
      return tell(
        '連結沒有啟用與否；不要了就 dd 作廢',
        '連結沒有啟用與否；不要了就刪除（作廢）',
      )
    for (const t of targets) {
      const reason = lockedReason(t, 'active', me, manage)
      if (reason) return say(reason, 'error')
    }
    const active = !targets.every((t) => t.active)
    const chosen = new Set(targets.map((t) => t.id))
    change(rows.map((r) => (chosen.has(r.id) ? { ...r, active } : r)))
    clearProblems(chosen)
    tell(
      active
        ? `已啟用 ${targets.length} 位（:w 儲存）`
        : `已停用 ${targets.length} 位：:w 儲存後他們會被登出，也不能再登入`,
      active
        ? `已啟用 ${targets.length} 位`
        : `已停用 ${targets.length} 位：他們會被登出，也不能再登入`,
    )
  }

  /** A link's token: as the server keeps it (ADR-135), or as made here. */
  function tokenOf(row: UserRow): string | null {
    if (row.kind === 'user' || row.kind === 'email') return null
    return tokens.get(row.id) ?? (row.base as OpenLink | null)?.token ?? null
  }

  /** `yy` and the copy button: copies a link while it can be used. */
  async function copyLink(row: UserRow | undefined) {
    if (!row || row.kind === 'user' || row.kind === 'email')
      return say('游標移到連結上再 yy', 'error')
    const token = tokenOf(row)
    if (!token)
      return say(
        row.base
          ? '伺服器沒有設定 FACTUAL_ENCRYPTION_KEY，連結只能在建立時複製；要再給就作廢它、建一條新的'
          : '先 :w 儲存，連結才會產生',
        'error',
      )
    await copy(linkUrl(window.location.origin, row, token), row.id)
  }

  async function copy(url: string, id: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopied({ id, at: Date.now() })
      say(`已複製：${url}`)
    } catch {
      say(`複製不了，請自己選取：${url}`)
    }
  }

  // ---------- cells

  function startInsertAt(index: number, colIndex: number, clear = false) {
    const row = rows.at(index)
    const col = columns[colIndex]
    if (!row) return say('還沒有使用者')
    if (col === 'active') return toggleActive({ from: index, to: index })
    const reason = lockedReason(row, col, me, manage)
    if (reason) return say(reason, 'error')
    setSub(null)
    setSubEdit(false)
    setCursor({ row: index, col: colIndex })
    setEdit(clear ? '' : userCellText(row, col))
    setPick(0)
    setNavigated(false)
    setMode('insert')
  }

  /** `i` under the caller's line: a group opens, a password is typed, an account is linked. */
  function startOwn(line: OwnLine, clear: boolean) {
    if (line.kind === 'group') return toggleGroup(line.group)
    if (line.kind === 'token') {
      if (line.token.deleted)
        return tell('這個權杖已標記撤銷；dd 取消', '這個權杖已撤銷', 'error')
      setSubEdit(true)
      setEdit(clear ? '' : line.token.name)
      setMode('insert')
      return
    }
    if (line.kind === 'account') {
      if (line.account.identity)
        return say(
          `已連結 ${line.account.name}（${line.account.identity.email || '沒有 email'}）；dd 解除`,
        )
      if (line.account.disabled)
        return say('這個登入方式已停用，不能再連結', 'error')
      if (dirty > 0)
        return tell(
          '連結會離開這一頁：先 :w 儲存，或 :e! 放棄變更，再去連結',
          '連結會離開這一頁：等變更儲存好（或改好有問題的列）再去連結',
          'error',
        )
      window.location.href = oidcLinkUrl(line.account.code)
      return
    }
    setSubEdit(true)
    setEdit(clear ? '' : passwords[line.field])
    setMode('insert')
  }

  function suggestions(): Array<Suggestion> {
    if (mode !== 'insert' || !current || subEdit || column !== 'role') return []
    return rankCell(
      (Object.keys(roleLabels) as Array<InstanceRole>).map((r) => ({
        value: roleLabels[r],
        label: roleLabels[r],
        hint: r === 'admin' ? '管理使用者、登入方式、國定假日' : undefined,
      })),
      edit,
      userCellText(current, column),
      (o) => o.value,
    )
  }

  function chosenText(): string {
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
    const next = userPatch(current, column, text)
    if (typeof next === 'string') {
      say(next, 'error')
      return false
    }
    putRow(next)
    setMessage(null)
    return true
  }

  /** Takes the password typed (and returns them all); Tab goes on to the next one. */
  function commitPassword(move: 'stay' | 'next' | 'prev'): Passwords {
    if (ownLine?.kind === 'token') {
      commitToken(ownLine.token)
      return passwords
    }
    if (ownLine?.kind !== 'password') return passwords
    const next = { ...passwords, [ownLine.field]: edit }
    setPasswords(next)
    setEdit('')
    if (move === 'stay') {
      setSubEdit(false)
      setMode('normal')
      return next
    }
    const to = (sub ?? 0) + (move === 'next' ? 1 : -1)
    const line = own.at(to)
    if (to < 0 || line?.kind !== 'password') {
      setSubEdit(false)
      setMode('normal')
      return next
    }
    setSub(to)
    setEdit(next[line.field])
    return next
  }

  /** A click elsewhere while editing takes what was typed. */
  function finishEditing(): boolean {
    if (mode !== 'insert') return true
    if (subEdit) {
      commitPassword('stay')
      return true
    }
    if (!commitCell(chosenText())) return false
    setMode('normal')
    return true
  }

  // ---------- saving

  function messageFor(code: string, fallback: string): string {
    if (userProblemMessages[code]) return userProblemMessages[code]
    const known = errorCodeMessage(code)
    return known === '發生未知錯誤' ? fallback : known
  }

  function codeOf(error: unknown): string {
    return error && typeof error === 'object' && 'code' in error
      ? String(error.code)
      : ''
  }

  function reportProblems(found: Map<string, UserProblem>): false {
    setProblems(found)
    const first = rows.findIndex((r) => found.has(r.id))
    const p = found.get(rows[first]?.id ?? '')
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
      setSub(null)
      setCursor({ row: first, col: col >= 0 ? col : cursor.col })
    }
    say(`${found.size} 列有問題，沒有儲存：${p?.message ?? ''}`, 'error')
    return false
  }

  /** Puts the cursor on one of the caller's own lines with a problem, its group open. */
  function reportOwn(
    group: OwnGroup,
    where: (l: OwnLine) => boolean,
    text: string,
  ): false {
    // Standard mode saved by itself: the cursor stays where the user went.
    if (standard) {
      say(`${text}（改好就會儲存）`, 'error')
      return false
    }
    const shown = new Set(open).add(group)
    setOpen(shown)

    const lines = ownLines(shown, loaded.hasPassword, loaded.accounts)
    const at = lines.findIndex(where)
    setCursor((c) => ({
      ...c,
      row: Math.max(
        0,
        rows.findIndex((r) => r.id === me),
      ),
    }))
    setSub(at >= 0 ? at : null)
    say(text, 'error')
    return false
  }

  /**
   * :w; `pw` are the passwords as just typed (Ctrl-s in a password line).
   * Standard mode saves as it goes (ADR-155): it leaves out `except`, the
   * line being typed in, and the passwords while one is typed (`typing`);
   * lines, passwords and unlinks with problems wait until they are fixed,
   * the rest is saved. The batch is all or nothing, so when the server
   * refuses lines the others are sent again once without them.
   */
  async function save(
    pw: Passwords = passwords,
    except: string | null = null,
    typing = false,
    toks: Array<TokenLine> = tokenEdits,
  ): Promise<boolean> {
    // Everything is checked before anything is sent.
    const found = new Map<string, UserProblem>()
    for (const [i, row] of rows.entries()) {
      if (row.id === except || states[i] === 'clean') continue
      const p = validateUserRow(row, rows)
      if (p) found.set(row.id, p)
    }
    if (found.size > 0) {
      reportProblems(found)
      if (!standard) return false
    }
    const ownNotes: Array<string> = []
    let typedNow = typing ? '' : pw.current || pw.next || pw.again
    const bad = typedNow ? passwordProblem(pw, loaded.hasPassword) : null
    if (bad) {
      if (!standard)
        return reportOwn(
          'password',
          (l) => l.kind === 'password' && l.field === bad.field,
          bad.message,
        )
      ownNotes.push(bad.message)
      typedNow = ''
    }
    let unlinking = unlink
    const lost = unlinkProblem(
      loaded.accounts,
      unlink,
      loaded.hasPassword,
      typedNow !== '',
    )
    if (lost) {
      if (!standard)
        return reportOwn(
          'accounts',
          (l) => l.kind === 'group' && l.group === 'accounts',
          lost,
        )
      ownNotes.push(lost)
      unlinking = new Set()
    }
    // Tokens wait while one is typed (standard mode saves the rest).
    let tokenSending = typing ? [] : toks.filter(tokenChanged)
    const badToken = tokenSending.find((t) => tokenProblem(t))
    if (badToken) {
      const text = tokenProblem(badToken) ?? ''
      if (!standard)
        return reportOwn(
          'tokens',
          (l) => l.kind === 'token' && l.token.id === badToken.id,
          text,
        )
      ownNotes.push(text)
      tokenSending = tokenSending.filter((t) => !tokenProblem(t))
    }

    const held = new Set([
      ...found.keys(),
      ...(except === null ? [] : [except]),
    ])
    const sending = rows.filter((r) => !held.has(r.id))
    const profile = held.has(me) ? null : profileChange(rows, me)
    const sizeOf = (b: UsersBatch) =>
      b.users.length +
      b.links.length +
      b.revoke.length +
      b.emails.length +
      b.removeEmails.length +
      (b.settings !== null ? 1 : 0)
    let body = toBatch(sending, settingsChanged ? settings : null)
    const batch = (manage || invite) && sizeOf(body) > 0
    if (
      !profile &&
      !typedNow &&
      unlinking.size === 0 &&
      tokenSending.length === 0 &&
      !batch
    ) {
      if (ownNotes.length > 0) say(`${ownNotes[0]}（改好就會儲存）`, 'error')
      else if (!standard) say('沒有需要儲存的變更')
      return found.size === 0 && ownNotes.length === 0
    }
    // What was sent, to tell it from what changed while it was out.
    const sent = new Map(
      sending
        .filter((r) => userStatus(r) !== 'clean')
        .map((r) => [r.id, JSON.stringify(r)]),
    )
    setSaving(true)
    const done: Array<string> = []
    try {
      // Each part is its own request; what was saved before a failure stays.
      if (profile) {
        const { error } = await api.PATCH('/me', { body: profile })
        if (error) {
          const meRow = rows.find((r) => r.id === me)
          return reportProblems(
            new Map([
              ...found,
              [
                meRow?.id ?? me,
                {
                  field:
                    codeOf(error) === 'invalid_display_name'
                      ? 'detail'
                      : 'name',
                  message: messageFor(codeOf(error), '儲存失敗'),
                },
              ],
            ]),
          )
        }
        done.push('帳號名稱')
      }
      if (typedNow) {
        const { error } = await api.PUT('/me/password', {
          body: { currentPassword: pw.current, newPassword: pw.next },
        })
        if (error)
          return reportOwn(
            'password',
            (l) =>
              l.kind === 'password' &&
              l.field ===
                (codeOf(error) === 'wrong_password' ? 'current' : 'next'),
            `${done.length ? `已儲存${done.join('、')}；` : ''}${messageFor(codeOf(error), '密碼沒有變更')}`,
          )
        setPasswords(noPasswords)
        done.push('密碼（其他裝置已登出）')
      }
      for (const id of unlinking) {
        const { error } = await api.DELETE('/me/identities/{id}', {
          params: { path: { id } },
        })
        if (error)
          return reportOwn(
            'accounts',
            (l) => l.kind === 'account' && l.account.identity?.id === id,
            `${done.length ? `已儲存${done.join('、')}；` : ''}${messageFor(codeOf(error), '解除連結失敗')}`,
          )
      }
      if (unlinking.size > 0) done.push(`解除 ${unlinking.size} 個第三方帳號`)

      let madeTokens: Array<{ id: string; token: string }> = []
      if (tokenSending.length > 0) {
        const {
          data: savedTokens,
          error,
          response,
        } = await api.POST('/me/tokens/batch', {
          body: tokenBatch(tokenSending),
        })
        if (response.status === 422 && error && 'errors' in error) {
          const p = error.errors.at(0)
          return reportOwn(
            'tokens',
            (l) => l.kind === 'token' && l.token.id === p?.id,
            `${done.length ? `已儲存${done.join('、')}；` : ''}${p ? messageFor(p.code, p.message) : '權杖沒有儲存'}`,
          )
        }
        if (!savedTokens) {
          say(
            `${done.length ? `已儲存${done.join('、')}；` : ''}${messageFor(codeOf(error), '權杖沒有儲存')}`,
            'error',
          )
          return false
        }
        madeTokens = savedTokens.created
        const sentTokens = new Map(
          tokenSending.map((t) => [t.id, JSON.stringify(t)]),
        )
        const fresh = tokenLines(savedTokens.tokens)
        // Lines not sent, or changed while it was out, stay as they are.
        setTokenEdits((cur) => {
          const out = [...fresh]
          for (const t of cur) {
            if (!tokenChanged(t) || sentTokens.get(t.id) === JSON.stringify(t))
              continue
            const i = out.findIndex((f) => f.id === t.id)
            if (i >= 0) out[i] = { ...t, base: out[i].base }
            else if (!t.base) out.push(t)
          }
          return out
        })
        setSecrets((m) => {
          const next = new Map(m)
          for (const c of madeTokens) next.set(c.id, c.token)
          return next
        })
        const revoked = tokenSending.filter((t) => t.deleted).length
        done.push(
          [
            madeTokens.length ? `${madeTokens.length} 個新權杖` : '',
            revoked ? `撤銷 ${revoked} 個權杖` : '',
            tokenSending.length - madeTokens.length - revoked ? '權杖設定' : '',
          ]
            .filter(Boolean)
            .join('、'),
        )
      }

      let created: Array<{ id: string; token: string }> = []
      for (let attempt = 0; batch && sizeOf(body) > 0; attempt++) {
        const {
          data: saved,
          error,
          response,
        } = await api.POST('/users/batch', {
          body,
        })
        if (response.status === 422 && error && 'errors' in error) {
          const fromServer = new Map<string, UserProblem>()
          for (const p of error.errors)
            fromServer.set(p.id, {
              field: userProblemColumn(p.field),
              message: messageFor(p.code, p.message),
            })
          if (!standard) return reportProblems(fromServer)
          for (const [id, p] of fromServer) {
            found.set(id, p)
            held.add(id)
            sent.delete(id)
          }
          // All or nothing: the other lines go again once, without these.
          if (attempt > 0) return reportProblems(found)
          body = toBatch(
            rows.filter((r) => !held.has(r.id)),
            settingsChanged ? settings : null,
          )
          continue
        }
        if (!saved) {
          say(
            `${done.length ? `已儲存${done.join('、')}；` : ''}${messageFor(codeOf(error), '儲存失敗，請稍後再試')}；其餘變更仍保留在草稿裡`,
            'error',
          )
          return false
        }
        created = saved.created
        done.push(
          `${saved.updated} 位使用者、${saved.created.length} 條新連結、作廢 ${saved.revoked} 條`,
        )
        break
      }

      const fresh = await reload()
      const saved = userRows(fresh.users, fresh.links, fresh.emails)
      const made = new Map(tokens)
      for (const c of created) made.set(c.id, c.token)
      setTokens(made)
      setLoaded(fresh)
      setSettings(fresh.settings)
      if (standard) {
        // Lines still unsaved (the one typed in, those with problems, and
        // any changed meanwhile) are laid over what was saved; undo keeps
        // working (rebaseUserLines).
        const lines = latest.current
        const left = lines.filter(
          (r) =>
            userStatus(r) !== 'clean' && sent.get(r.id) !== JSON.stringify(r),
        )
        const next = initialRows(saved, { version: DRAFT_VERSION, rows: left })
        setRows(next)
        setUnlink((u) => new Set([...u].filter((id) => !unlinking.has(id))))
        setProblems(found)
        setCursor((c) => {
          const at = lines[c.row]?.id
          const i = next.findIndex((r) => r.id === at)
          return { ...c, row: i >= 0 ? i : clamp(c.row, next.length) }
        })
        setSavedAt(Date.now())
        if (found.size > 0) reportProblems(found)
        else if (ownNotes.length > 0)
          say(`${ownNotes[0]}（改好就會儲存）`, 'error')
      } else {
        writeDraft(null)
        history.current = { undo: [], redo: [] }
        setRows(saved)
        setUnlink(new Set())
        setProblems(new Map())
        setSub(null)
        setCursor((c) => ({ ...c, row: clamp(c.row, saved.length) }))
      }
      const summary = `已儲存：${done.join('、')}`
      // The first new link goes to the clipboard at once.
      const first = created.at(0)
      const row = first && saved.find((r) => r.id === first.id)
      if (row) {
        // Not awaited: the clipboard may keep it waiting, and saving with it.
        void copy(linkUrl(window.location.origin, row, first.token), row.id)
        if (created.length > 1)
          say(`${summary}；第一條連結已複製，其他的按「複製連結」`)
      } else if (madeTokens.length > 0) {
        // A new token is shown this once: its command goes to the clipboard.
        const t = madeTokens[0]
        void copy(mcpCommand(window.location.origin, t.token), t.id).then(() =>
          say(`${summary}；Claude Code 的連線指令已複製（權杖只會顯示這一次）`),
        )
      } else if (
        !standard ||
        typedNow ||
        unlinking.size > 0 ||
        tokenSending.length > 0
      )
        say(summary)
      return true
    } catch {
      say('無法連線至伺服器；變更仍保留在草稿裡（密碼除外）', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  function discard() {
    const fresh = userRows(loaded.users, loaded.links, loaded.emails)
    writeDraft(null)
    change(fresh)
    setPasswords(noPasswords)
    setUnlink(new Set())
    setTokenEdits((ts) =>
      tokenLines(ts.flatMap((t) => (t.base ? [t.base] : []))),
    )
    setProblems(new Map())
    setSub(null)
    setCursor((c) => ({ ...c, row: clamp(c.row, fresh.length) }))
    say('已放棄所有未儲存的變更（u 可以復原列上的變更）')
  }

  async function runCommand(raw: string) {
    const cmd = raw.trim()
    setMode('normal')
    setCommand('')
    if (cmd === 'w') {
      tried.current = ''
      await save()
    } else if (cmd === 'e!') discard()
    else if (cmd === 'invite' || cmd.startsWith('invite '))
      openInvite(cmd.slice('invite'.length).trim())
    else if (cmd === 'reset') addReset()
    else if (cmd === 'approve' || cmd.startsWith('approve ')) {
      const row = approveCommand(cmd, manage, crypto.randomUUID())
      if (typeof row === 'string') return say(row, 'error')
      const next = [...rows, row]
      change(next)
      setSub(null)
      setCursor({ row: next.length - 1, col: columns.indexOf('name') })
      tell(
        row.username
          ? '已加一個預先核准的 email：:w 儲存後，用信任 email 的第三方帳號以它登入就會建立帳號'
          : '在帳號欄輸入要核准的 email（i 編輯）',
        row.username
          ? '已加一個預先核准的 email：用信任 email 的第三方帳號以它登入就會建立帳號'
          : '在帳號欄點一下，輸入要核准的 email',
      )
    } else if (cmd.startsWith('set')) {
      const next = settingCommand(cmd, settings, manage)
      if (typeof next === 'string') return say(next, 'error')
      setSettings(next)
      tell(`${settingsText(next)}；:w 儲存`, settingsText(next))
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
        return done(() => (ownLine ? deleteOwn(ownLine) : deleteRange(counted)))
      if (op === 'yy')
        return done(() =>
          ownLine?.kind === 'token'
            ? void copyToken(ownLine.token)
            : void copyLink(current),
        )
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
      if (op === 'za' || op === 'zo' || op === 'zc') return done(() => fold(op))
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
      case 'x':
        return done(() => {
          if (visual) setMode('normal')
          if (!visual && ownLine?.kind === 'token')
            return toggleWrite(ownLine.token)
          toggleActive(range)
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
      case 'y':
        pending.current = { count: p.count, op: k }
        return true
      case 'i':
      case 'a':
      case '<CR>':
      case '<F2>':
        return done(() =>
          ownLine
            ? startOwn(ownLine, false)
            : startInsertAt(cursor.row, cursor.col),
        )
      case 'c':
      case 's':
        return done(() =>
          ownLine
            ? startOwn(ownLine, true)
            : startInsertAt(cursor.row, cursor.col, true),
        )
      case 'o':
      case 'O':
        return done(() =>
          ownLine && groupOf(ownLine) === 'tokens' ? addToken() : openInvite(),
        )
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

  function runPassword(k: Key): boolean {
    switch (k) {
      case '<Tab>':
        commitPassword('next')
        return true
      case '<S-Tab>':
        commitPassword('prev')
        return true
      case '<CR>':
      case '<Esc>':
        commitPassword('stay')
        return true
      case '<C-c>':
        if (ownLine?.kind === 'token') {
          commitToken(ownLine.token, true)
          return true
        }
        setEdit('')
        setSubEdit(false)
        setMode('normal')
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (ownLine?.kind === 'token') {
          tried.current = ''
          void save(passwords, null, false, commitToken(ownLine.token))
          return true
        }
        void save(commitPassword('stay'))
        return true
      default:
        if ([...k].length === 1) {
          setEdit((e) => e + k)
          return true
        }
        return false
    }
  }

  function runInsert(k: Key): boolean {
    if (subEdit) return runPassword(k)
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
      case '<S-Tab>':
      case '<CR>':
        if (commitCell(chosenText())) setMode('normal')
        return true
      case '<Esc>':
        if (dropOpened()) return true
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

  /** A click on a cell of a line. */
  function pickCell(index: number, col: number, click: Click) {
    if (!finishEditing()) return
    setMode('normal')
    setSub(null)
    setCursor({ row: index, col })
    if (!standard) {
      if (click.enter) startInsertAt(index, col)
      return
    }
    if (click.extend) return tickRange(tickFrom.current, index)
    if (click.toggle) return toggleTick(index)
    tickFrom.current = index
    const row = rows.at(index)
    if (!row) return
    // A click edits the cell at once, the caret where it was; 啟用 toggles.
    const reason =
      columns[col] === 'active'
        ? null
        : lockedReason(row, columns[col], me, manage)
    if (reason) return say(reason)
    setCaretPoint({ x: click.x, y: click.y })
    startInsertAt(index, col)
  }

  /** Starts editing the cursor's cell (or own line) from the keyboard. */
  function editHere(first?: string) {
    setCaretPoint(null)
    if (ownLine) {
      if (ownLine.kind === 'password' || ownLine.kind === 'token') {
        startOwn(ownLine, first !== undefined)
        if (first !== undefined) setEdit(first)
      } else if (first === undefined) startOwn(ownLine, false)
      return
    }
    startInsertAt(cursor.row, cursor.col, first !== undefined)
    if (first !== undefined) setEdit(first)
  }

  /** Ordinary keys on the grid in standard mode; false leaves them to the browser. */
  function standardKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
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
    if (e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        const step = e.key === 'ArrowDown' ? 1 : -1
        if (e.shiftKey && sub === null) {
          tickRange(tickFrom.current, cursor.row + step)
          moveTo(cursor.row + step, cursor.col)
          return true
        }
        const to = step > 0 ? down(1) : up(1)
        tickFrom.current = to
        return true
      }
      case 'ArrowRight':
      case 'ArrowLeft':
      case 'Tab': {
        const step =
          e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1
        if (sub === null) moveTo(cursor.row, cursor.col + step)
        return true
      }
      case 'Home':
        moveTo(cursor.row, 0)
        return true
      case 'End':
        moveTo(cursor.row, columns.length - 1)
        return true
      case 'Enter':
      case 'F2':
        editHere()
        return true
      case ' ':
        if (sub === null) toggleTick(cursor.row)
        else if (ownLine) editHere()
        return true
      case 'Delete':
      case 'Backspace':
        if (ownLine) deleteOwn(ownLine)
        else deleteLines(targetIds())
        return true
      case 'Escape':
        setTicked(new Set())
        setMessage(null)
        return true
      case ':':
        // The command line stays in standard mode.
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
    const keep = () => {
      if (!commitCell(chosenText())) return false
      setMode('normal')
      return true
    }
    if (ctrl && e.key.toLowerCase() === 's') {
      if (keep()) {
        tried.current = ''
        void save()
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
        if (keep()) moveTo(cursor.row + (below ? 1 : -1), cursor.col)
        return true
      }
      case 'Tab':
        if (keep()) moveTo(cursor.row, cursor.col + (e.shiftKey ? -1 : 1))
        return true
      // Enter keeps the cell and goes to the line below, as a spreadsheet.
      case 'Enter':
        if (keep()) moveTo(cursor.row + 1, cursor.col)
        return true
      // Esc gives the cell up.
      case 'Escape':
        return runInsert('<C-c>')
    }
    return false
  }

  /**
   * Keys in a password line in standard mode: Enter and Tab go on to the
   * next password (the passwords are saved once none is being typed), Esc
   * gives the line up.
   */
  function standardPasswordKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      tried.current = ''
      if (ownLine?.kind === 'token')
        void save(passwords, null, false, commitToken(ownLine.token))
      else void save(commitPassword('stay'))
      return true
    }
    if (ctrl || e.altKey) return false
    switch (e.key) {
      case 'Enter':
      case 'Tab':
        commitPassword(e.shiftKey ? 'prev' : 'next')
        return true
      case 'Escape':
        return runPassword('<C-c>')
    }
    return false
  }

  /** The context menu opens on a line: on the ticked ones if it is one of them. */
  function onContextLine(e: React.MouseEvent) {
    const target = e.target as HTMLElement
    if (target.closest('[data-cell-editor]')) return
    if (!finishEditing()) return
    const ownAt = target.closest<HTMLElement>('[data-own]')
    if (ownAt) {
      setTicked(new Set())
      setCursor((c) => ({
        ...c,
        row: Math.max(
          0,
          rows.findIndex((r) => r.id === me),
        ),
      }))
      setSub(Number(ownAt.dataset.own))
      return
    }
    const el = target.closest<HTMLElement>('[data-row-id]')
    const index = el ? rows.findIndex((r) => r.id === el.dataset.rowId) : -1
    if (index < 0) return
    if (standard) {
      if (!ticked.has(rows[index].id)) setTicked(new Set())
    } else if (mode === 'visual') {
      // On the selection the menu acts on it; elsewhere on that line alone.
      if (selection && index >= selection.from && index <= selection.to) return
      setMode('normal')
    }
    const col = Number(target.closest<HTMLElement>('[data-col]')?.dataset.col)
    setSub(null)
    setCursor((c) => ({ row: index, col: Number.isNaN(col) ? c.col : col }))
  }

  /** The context menu's items, on the own line under the cursor or on `targetIds()`. */
  function lineMenu() {
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    // A menu action ends a visual selection, as its key would.
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') setMode('normal')
      void run()
    }
    const close = (e: Event) => {
      e.preventDefault()
      if (mode !== 'insert' && mode !== 'command')
        gridRef.current?.focus({ preventScroll: true })
    }
    if (ownLine) {
      const l = ownLine
      const identity = l.kind === 'account' ? l.account.identity : null
      return (
        <ContextMenuContent className="w-56" onCloseAutoFocus={close}>
          {l.kind === 'group' && (
            <ContextMenuItem onSelect={act(() => toggleGroup(l.group))}>
              {open.has(l.group) ? '收合' : '展開'}
              {keys('za')}
            </ContextMenuItem>
          )}
          {groupOf(l) === 'tokens' && (
            <ContextMenuItem onSelect={act(addToken)}>
              新增存取權杖{keys('o')}
            </ContextMenuItem>
          )}
          {l.kind === 'token' && (
            <>
              <ContextMenuItem
                disabled={l.token.deleted}
                onSelect={act(() => startOwn(l, false))}
              >
                改名稱{keys('i', 'Enter')}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={l.token.deleted}
                onSelect={act(() => toggleWrite(l.token))}
              >
                {l.token.write ? '改成只能讀取' : '允許記帳'}
                {keys('x')}
              </ContextMenuItem>
              {!isOAuthLine(l.token) && (
                <ContextMenuItem
                  disabled={!secrets.has(l.token.id)}
                  onSelect={act(() => copyToken(l.token))}
                >
                  複製 Claude Code 連線指令{keys('yy')}
                </ContextMenuItem>
              )}
              <ContextMenuItem
                variant={l.token.deleted ? 'default' : 'destructive'}
                onSelect={act(() => deleteOwn(l))}
              >
                {!l.token.base
                  ? '取消新增'
                  : l.token.deleted
                    ? '取消撤銷'
                    : '撤銷'}
                {keys('dd', 'Delete')}
              </ContextMenuItem>
            </>
          )}
          {l.kind === 'password' && (
            <>
              <ContextMenuItem onSelect={act(() => startOwn(l, false))}>
                輸入{passwordLabels[l.field]}
                {keys('i', 'Enter')}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={!passwords[l.field]}
                onSelect={act(() => deleteOwn(l))}
              >
                清掉{keys('dd', 'Delete')}
              </ContextMenuItem>
            </>
          )}
          {l.kind === 'account' &&
            (identity ? (
              <ContextMenuItem
                variant={unlink.has(identity.id) ? 'default' : 'destructive'}
                onSelect={act(() => deleteOwn(l))}
              >
                {unlink.has(identity.id) ? '取消解除' : '解除連結'}
                {keys('dd', 'Delete')}
              </ContextMenuItem>
            ) : (
              <ContextMenuItem
                disabled={l.account.disabled}
                onSelect={act(() => startOwn(l, false))}
              >
                連結 {l.account.name}
                {keys('i', 'Enter')}
              </ContextMenuItem>
            ))}
        </ContextMenuContent>
      )
    }
    const ids = targetIds()
    const chosen = linesOf(ids)
    const one = chosen.length === 1 ? chosen[0] : null
    const users = chosen.filter(
      (r) => r.kind === 'user' && !lockedReason(r, 'active', me, manage),
    )
    const links = chosen.filter((r) => r.kind !== 'user')
    const restore = links.length > 0 && links.every((r) => r.deleted)
    const word = links.every((r) => r.kind === 'email') ? '移除' : '作廢'
    return (
      <ContextMenuContent className="w-60" onCloseAutoFocus={close}>
        {one && isLink(one) && (
          <ContextMenuItem
            disabled={one.deleted || tokenOf(one) === null}
            onSelect={act(() => copyLink(one))}
          >
            複製連結{keys('yy')}
          </ContextMenuItem>
        )}
        {invite && (
          <ContextMenuItem onSelect={act(() => openInvite())}>
            邀請新的使用者{keys('o')}
          </ContextMenuItem>
        )}
        {manage && one?.kind === 'user' && one.id !== me && (
          <ContextMenuItem onSelect={act(addReset)}>
            產生重設密碼的連結{keys(':reset')}
          </ContextMenuItem>
        )}
        {manage && (
          <ContextMenuItem
            onSelect={act(() => {
              setCommand('approve ')
              setMode('command')
            })}
          >
            預先核准 email…{keys(':approve')}
          </ContextMenuItem>
        )}
        {users.length > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={act(() => toggleActiveLines(users.map((u) => u.id)))}
            >
              {users.every((u) => u.active) ? '停用' : '啟用'}
              {users.length > 1 ? ` ${users.length} 位` : ''}
              {keys('x')}
            </ContextMenuItem>
          </>
        )}
        {links.length > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant={restore ? 'default' : 'destructive'}
              onSelect={act(() => deleteLines(links.map((r) => r.id)))}
            >
              {restore ? `取消${word}` : word}
              {links.length > 1 ? ` ${links.length} 條` : ''}
              {keys('dd', 'Delete')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    )
  }

  const feed = useKeyFeed(keymap, 'users', (k) => {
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
  const valueLeft = gutter + OWN_INDENT + OWN_LABEL
  const valueWidth = Math.max(
    240,
    Math.min(520, Math.max(room, layout.width) - valueLeft - 16),
  )

  function ownLineView(l: OwnLine, li: number, on: boolean) {
    const typing = on && mode === 'insert' && subEdit
    let label: React.ReactNode
    let value: React.ReactNode
    if (l.kind === 'group') {
      const isOpen = open.has(l.group)
      const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon
      const linked = loaded.accounts.filter((a) => a.identity).length
      label = (
        <span className="flex items-center gap-1 text-foreground">
          <Chevron className="size-3.5 text-muted-foreground" />
          {l.group === 'password'
            ? '密碼'
            : l.group === 'accounts'
              ? `第三方帳號（${linked}）`
              : `存取權杖（${tokenEdits.filter((t) => t.base && !t.deleted).length}）`}
        </span>
      )
      const revoking = tokenEdits.filter((t) => t.deleted).length
      value =
        l.group === 'tokens' ? (
          <span className="flex items-center gap-2 text-muted-foreground">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded px-1.5 text-xs text-foreground hover:bg-accent"
              onMouseDown={(e) => {
                e.stopPropagation()
                e.preventDefault()
                if (e.button !== 0 || !finishEditing()) return
                addToken()
              }}
            >
              <PlusIcon className="size-3.5" />
              新增
            </button>
            {revoking > 0
              ? `${revoking} 個將撤銷${standard ? '' : '（:w 儲存）'}`
              : '讓 Claude 讀取預算、幫你記帳（MCP 連線用）'}
          </span>
        ) : l.group === 'password' ? (
          <span className="text-muted-foreground">
            {typed
              ? standard
                ? '已填新密碼（三個都填好就會儲存）'
                : '已填新密碼（:w 儲存）'
              : loaded.hasPassword
                ? '已設定'
                : '還沒設定；設了之後就能用帳號密碼登入'}
          </span>
        ) : (
          <span className="text-muted-foreground">
            {unlink.size > 0
              ? `${unlink.size} 個將解除${standard ? '' : '（:w 儲存）'}`
              : ''}
          </span>
        )
    } else if (l.kind === 'password') {
      label = passwordLabels[l.field]
      value = passwords[l.field] ? (
        <span className="font-mono">
          {'•'.repeat(Math.min(passwords[l.field].length, 16))}
        </span>
      ) : (
        <span className="text-muted-foreground/60">
          {l.field === 'next' ? '至少 8 個字元' : ''}
        </span>
      )
    } else if (l.kind === 'token') {
      const t = l.token
      const secret = secrets.get(t.id)
      const oauth = isOAuthLine(t)
      label = (
        <span className="flex items-center gap-1.5 text-foreground">
          {oauth ? (
            <PlugIcon className="size-3.5 text-muted-foreground" />
          ) : (
            <KeyRoundIcon className="size-3.5 text-muted-foreground" />
          )}
          {oauth ? '連線' : '權杖'}
        </span>
      )
      // What it may do, a switch for the mouse as `x` is for the keys.
      const access = (
        <button
          type="button"
          title={t.write ? '按一下改成只能讀取' : '按一下允許記帳'}
          className={cn(
            'inline-flex shrink-0 items-center rounded border px-1.5 text-xs hover:bg-accent',
            t.write
              ? 'border-kraft/60 text-kraft'
              : 'border-rule text-muted-foreground',
          )}
          onMouseDown={(e) => {
            e.stopPropagation()
            e.preventDefault()
            if (e.button !== 0 || !finishEditing()) return
            setCursor((c) => ({
              ...c,
              row: Math.max(
                0,
                rows.findIndex((r) => r.id === me),
              ),
            }))
            setSub(li)
            gridRef.current?.focus({ preventScroll: true })
            toggleWrite(t)
          }}
        >
          {tokenAccessText(t.write)}
        </button>
      )
      value = t.deleted ? (
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-muted-foreground line-through">
            {t.name}
          </span>
          <span className="shrink-0 text-xs text-destructive">
            將撤銷{standard ? '' : '（:w 儲存；再 dd 取消）'}
          </span>
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0">
            {t.name || <span className="text-muted-foreground/60">名稱</span>}
          </span>
          {access}
          {secret ? (
            <>
              <code className="min-w-0 truncate font-mono text-xs">
                {secret}
              </code>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 text-xs text-foreground hover:bg-accent"
                onMouseDown={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  if (e.button !== 0 || !finishEditing()) return
                  // The cursor goes to the token copied.
                  setCursor((c) => ({
                    ...c,
                    row: Math.max(
                      0,
                      rows.findIndex((r) => r.id === me),
                    ),
                  }))
                  setSub(li)
                  gridRef.current?.focus({ preventScroll: true })
                  void copyToken(t)
                }}
              >
                {copied?.id === t.id ? (
                  <CheckIcon className="size-3.5 text-positive" />
                ) : null}
                複製連線指令
              </button>
              <span className="shrink-0 text-xs text-kraft">
                只會顯示這一次
              </span>
            </>
          ) : (
            <span className="truncate text-xs text-muted-foreground">
              {t.base
                ? tokenUsedText(t.base)
                : standard
                  ? '按 Enter 後產生'
                  : ':w 儲存後產生'}
            </span>
          )}
        </span>
      )
    } else {
      const a = l.account
      const marked = a.identity && unlink.has(a.identity.id)
      label = (
        <span className="flex items-center gap-1.5 text-foreground">
          <BrandIcon slug={a.icon} className="size-3.5" />
          <span className="truncate">{a.name}</span>
        </span>
      )
      value = a.identity ? (
        <span
          className={cn(
            'truncate',
            marked && 'text-muted-foreground line-through',
          )}
        >
          {a.identity.email || '已連結'}
          <span className="ml-2 text-xs text-muted-foreground">
            {a.disabled
              ? '登入方式已停用'
              : a.identity.lastLoginAt
                ? `上次登入 ${new Date(a.identity.lastLoginAt).toLocaleDateString()}`
                : '還沒用來登入過'}
          </span>
          {marked && (
            <span className="ml-2 text-xs text-destructive no-underline">
              將解除
            </span>
          )}
        </span>
      ) : (
        <span className="text-muted-foreground">
          {standard ? '尚未連結 · 點這裡去連結' : '尚未連結 · i 或點這裡去連結'}
        </span>
      )
    }
    return (
      <div
        key={
          l.kind === 'group'
            ? `g-${l.group}`
            : l.kind === 'password'
              ? `p-${l.field}`
              : l.kind === 'token'
                ? `t-${l.token.id}`
                : `a-${l.account.code}`
        }
        data-own={li}
        className={cn(
          'relative border-b border-rule/40 bg-card/40 text-sm leading-normal',
          standard &&
            (l.kind === 'password' || l.kind === 'token') &&
            'cursor-text',
        )}
        style={{ height: ROW_HEIGHT }}
        onMouseDown={(e) => {
          e.preventDefault()
          // Right clicks are the context menu's.
          if (e.button !== 0) return
          if (!finishEditing()) return
          setMode('normal')
          setCursor((c) => ({ ...c, row: rows.findIndex((r) => r.id === me) }))
          setSub(li)
          gridRef.current?.focus({ preventScroll: true })
          // A click opens a group or goes to link an account; a double click
          // edits, a single one in standard mode (ADR-155).
          if (
            l.kind === 'group' ||
            (l.kind === 'account' && !l.account.identity) ||
            e.detail === 2 ||
            (standard && (l.kind === 'password' || l.kind === 'token'))
          )
            startOwn(l, false)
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
          style={{ left: gutter + (l.kind === 'group' ? 0 : 12) }}
        />
        <span
          className="absolute inset-y-0 flex items-center truncate pr-2 text-xs text-muted-foreground"
          style={{
            left: gutter + OWN_INDENT + (l.kind === 'group' ? 0 : 12),
            width: OWN_LABEL,
          }}
        >
          {label}
        </span>
        <span
          className="absolute inset-y-0 flex min-w-0 items-center overflow-hidden px-2 whitespace-nowrap"
          style={{ left: valueLeft, width: valueWidth }}
        >
          {value}
        </span>
        {on && !typing && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 z-10 border-2 border-kraft/40 group-focus:border-kraft"
            style={{ left: valueLeft, width: valueWidth, height: ROW_HEIGHT }}
          />
        )}
        {typing && (
          <div
            data-cell-editor
            className="absolute top-0 z-30"
            style={{ left: valueLeft, width: valueWidth }}
          >
            <CellEditor
              inputRef={inputRef}
              value={edit}
              label={l.kind === 'password' ? passwordLabels[l.field] : '名稱'}
              width={valueWidth}
              options={[]}
              pick={-1}
              secret={l.kind === 'password'}
              onChange={setEdit}
              onKeyDown={(e) => {
                if (!standard)
                  return feed.onInsertKeyDown(e, (n) =>
                    setEdit(eraseBeforeCaret(inputRef.current, edit, n)),
                  )
                if (e.nativeEvent.isComposing) return
                if (standardPasswordKey(e)) e.preventDefault()
              }}
              onChoose={() => {}}
            />
          </div>
        )}
      </div>
    )
  }

  const tickedLines = linesOf(targetIds())
  const tickedUsers = tickedLines.filter(
    (r) => r.kind === 'user' && !lockedReason(r, 'active', me, manage),
  )
  const tickedLinks = tickedLines.filter((r) => r.kind !== 'user')

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          addLabel="邀請新的使用者"
          onAdd={
            invite
              ? () => {
                  if (finishEditing()) openInvite()
                }
              : undefined
          }
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="列"
          actions={[
            ...(tickedUsers.length > 0
              ? [
                  {
                    label: tickedUsers.every((u) => u.active) ? '停用' : '啟用',
                    run: () => toggleActiveLines(tickedUsers.map((u) => u.id)),
                  },
                ]
              : []),
            ...(tickedLinks.length > 0
              ? [
                  {
                    label: tickedLinks.every((r) => r.kind === 'email')
                      ? '移除'
                      : '作廢',
                    run: () => deleteLines(tickedLinks.map((r) => r.id)),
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
        aria-label="使用者"
        aria-rowcount={rows.length}
        data-pane="users"
        data-editor
        onKeyDown={
          mode === 'normal'
            ? standard
              ? (e) => {
                  if (e.nativeEvent.isComposing) return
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
                  target.closest(
                    '[data-row-id], [data-own], [data-cell-editor]',
                  )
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
                        c === 'active' && 'justify-center',
                      )}
                    >
                      {userLabels[c]}
                    </span>
                  ))}
                </div>

                {rows.map((row, index) => {
                  const at = index === cursor.row
                  const selected =
                    (selection !== null &&
                      index >= selection.from &&
                      index <= selection.to) ||
                    (standard && ticked.has(row.id))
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
                      <UserLine
                        row={row}
                        rows={rows}
                        index={index}
                        layout={layout}
                        state={states[index]}
                        problem={problems.get(row.id)}
                        me={me}
                        canCopy={tokenOf(row) !== null}
                        onCopy={() => void copyLink(row)}
                        copied={copied?.id === row.id ? copied.at : 0}
                        first={
                          index > 0 &&
                          rows[index - 1].kind === 'user' &&
                          row.kind !== 'user'
                        }
                        standard={standard}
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
                            left: layout.lefts[column],
                            width: layout.widths[column],
                          }}
                        >
                          <CellEditor
                            inputRef={inputRef}
                            value={edit}
                            label={
                              column === 'detail'
                                ? row.kind === 'user'
                                  ? '顯示名稱'
                                  : '備註'
                                : column === 'name' && row.kind === 'email'
                                  ? 'email'
                                  : userLabels[column]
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
                              if (commitCell(options[i].value))
                                setMode('normal')
                            }}
                          />
                        </div>
                      )}
                      {row.id === me &&
                        own.map((l, li) =>
                          ownLineView(l, li, at && sub === li),
                        )}
                    </div>
                  )
                })}
              </div>
            </div>
          </ContextMenuTrigger>
          {lineMenu()}
        </ContextMenu>
      </div>

      <KeyHelp
        standard={standard}
        extra={userStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={userKeys}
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
            title={line.text}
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
              ? `已選 ${selection.to - selection.from + 1} 列 · x 停用/啟用 · d 作廢連結 · Esc 取消`
              : standard
                ? `點格子編輯 · 點箭頭展開密碼和第三方帳號 · 右鍵更多動作（邀請、重設密碼） · : 指令 · 改完自動儲存${manage ? ` · ${settingsText(settings)}` : ''}`
                : manage
                  ? `hjkl 移動 · i 編輯 · x 停用 · o 邀請 · :reset 重設密碼 · :w 儲存 · ? 快捷鍵 · ${settingsText(settings)}${settingsChanged ? '（未儲存）' : ''}`
                  : invite
                    ? 'i 改帳號和名稱 · za 展開密碼和第三方帳號 · o 邀請新的使用者 · dd 作廢連結 · :w 儲存 · ? 快捷鍵'
                    : 'i 改帳號和名稱 · za 展開密碼和第三方帳號 · :w 儲存 · ? 快捷鍵'}
          </span>
        )}
      </div>
    </div>
  )
}

function UserLine({
  row,
  rows,
  index,
  layout,
  state,
  problem,
  me,
  canCopy,
  onCopy,
  copied,
  first,
  standard,
  ticked,
  onTick,
  onPick,
}: {
  row: UserRow
  rows: Array<UserRow>
  index: number
  layout: Layout
  state: UserRowStatus
  problem: UserProblem | undefined
  me: string
  /** Whether the link's token is known (it can be copied). */
  canCopy: boolean
  onCopy: () => void
  /** When the link was last copied (0: not just now), for its button. */
  copied: number
  /** The first link after the users: a rule above it. */
  first: boolean
  standard: boolean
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

  function content(c: UserColumn, col: number): React.ReactNode {
    const bad = problem?.field === c && 'text-destructive'
    switch (c) {
      case 'name':
        return (
          <span key={c} data-col={col} className={cn(cell, 'gap-1.5', bad)}>
            {row.kind === 'user' ? (
              <>
                <span className="truncate">{row.username}</span>
                {row.id === me && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    （你）
                  </span>
                )}
              </>
            ) : row.kind === 'email' ? (
              <>
                <MailIcon className={cn('size-3.5 shrink-0', muted)} />
                <span className="truncate font-mono">
                  {row.username || (
                    <span className="text-muted-foreground/60">email</span>
                  )}
                </span>
              </>
            ) : (
              <>
                <LinkIcon className={cn('size-3.5 shrink-0', muted)} />
                <span className={cn('truncate', muted)}>
                  {row.kind === 'reset'
                    ? `重設 ${usernameOf(row, rows) || '?'}`
                    : '邀請'}
                </span>
              </>
            )}
          </span>
        )
      case 'detail':
        return (
          <span key={c} data-col={col} className={cn(cell, bad)}>
            <span className="truncate">
              {row.kind === 'user'
                ? row.displayName
                : row.note || (
                    <span className="text-muted-foreground/60">
                      {(row.kind === 'join' || row.kind === 'email') &&
                      !row.base
                        ? '給誰的（可不填）'
                        : ''}
                    </span>
                  )}
            </span>
          </span>
        )
      case 'role':
        return (
          <span key={c} data-col={col} className={cn(cell, bad)}>
            {row.kind === 'user' ? roleLabels[row.role] : ''}
          </span>
        )
      case 'login':
        return (
          <span key={c} data-col={col} className={cn(cell, 'gap-2', muted)}>
            <span className="truncate">{loginText(row)}</span>
            {/* The mouse's way to copy, as yy is the keyboard's. */}
            {canCopy && !row.deleted && (
              <CopyButton
                title="複製連結（yy）"
                label="複製連結"
                copied={copied}
                onCopy={onCopy}
              />
            )}
          </span>
        )
      case 'when':
        return (
          <span key={c} data-col={col} className={cn(cell, muted)}>
            {whenText(row, standard)}
          </span>
        )
      case 'active':
        return (
          <span
            key={c}
            data-col={col}
            className={cn(cell, 'justify-center', muted, bad)}
          >
            {row.kind === 'user' && row.active && (
              <CheckIcon className="size-4 text-foreground" aria-label="啟用" />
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
      className={cn(
        'relative grid border-b border-rule/60 text-sm leading-normal',
        first && 'border-t border-t-rule',
        row.deleted && 'text-muted-foreground line-through',
        row.kind === 'user' && !row.active && 'text-muted-foreground',
        standard && 'cursor-text',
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
        {marker}
      </span>

      {userColumns.map((c, col) => content(c, col))}
    </div>
  )
}
