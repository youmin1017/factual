import { CheckIcon, CopyIcon, KeyRoundIcon, PlugIcon } from 'lucide-react'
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
import {
  isOAuthLine,
  mcpCommand,
  mergeSaved,
  newTokenLine,
  phoneHeader,
  tokenAccessText,
  tokenBatch,
  tokenCellText,
  tokenColumns,
  tokenExamples,
  tokenLabels,
  tokenLines,
  tokenProblem,
  tokenProblemMessages,
  tokenStatus,
} from '#/lib/connector'
import { setEditorStatus } from '#/lib/editorStatus'
import { gridLayout } from '#/lib/grid-layout'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import { plainWords, rebaseLines } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret } from '../register/cell-editor'
import {
  KeyHelp,
  connectorKeys,
  connectorStandard,
  phoneTokenKeys,
  phoneTokenStandard,
} from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import type {
  AccessToken,
  TokenColumn,
  TokenLine,
  TokenPurpose,
} from '#/lib/connector'
import type { GridLayout } from '#/lib/grid-layout'
import type { Key, Keymap, Pane } from '#/lib/keymap'

// The grid of the MCP page (ADR-190), the caller's tokens and OAuth
// connections, and of the 手機通知 page (ADR-241), the phones' tokens: one
// grid, `pages` saying what differs. Edited as every list is (ADR-116): `o` makes a token, `i`
// renames, `x` lets it write or only read, `dd` revokes at :w; standard
// mode (ADR-155) ticks, clicks and saves as it goes. Saved through
// `POST /me/tokens/batch`. A new token is shown once, above the grid, and
// what it is pasted as goes to the clipboard; nothing is kept in a draft.

const ROW_HEIGHT = 32
const GUTTER = 28
const STANDARD_GUTTER = 52
const widths: Record<TokenColumn, number> = {
  name: 200,
  kind: 160,
  write: 88,
  created: 104,
  used: 104,
}
const stretch: Record<TokenPurpose, Partial<Record<TokenColumn, number>>> = {
  connector: { name: 0.6, kind: 0.4 },
  phone: { name: 1 },
}

/** How narrow a column may get before the grid scrolls sideways. */
const narrowest: Partial<Record<TokenColumn, number>> = {
  name: 140,
  kind: 120,
  write: 80,
  created: 88,
  used: 88,
}

type Layout = GridLayout<TokenColumn>

const layoutOf = (
  purpose: TokenPurpose,
  room: number,
  gutter: number,
): Layout =>
  gridLayout({
    columns: tokenColumns[purpose],
    widths,
    narrowest,
    stretch: stretch[purpose],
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

/** The name is the first column of both pages. */
const nameCol = 0

/** What the two pages say and copy differently. */
const pages: Record<
  TokenPurpose,
  {
    pane: Pane
    label: string
    keys: typeof connectorKeys
    standard: typeof connectorStandard
    /** The `:` commands of the page, from its `?` reference. */
    commands: ReturnType<typeof commandsOf>
    /** A new token as it is shown, and as it is copied. */
    shown: (token: string) => string
    copied: (token: string) => string
    copyLabel: string
    copiedText: string
    /** What revoking takes away. */
    lost: string
    hints: { vim: string; standard: string; visual: string }
  }
> = {
  connector: {
    pane: 'connector',
    label: '權杖和連線',
    keys: connectorKeys,
    standard: connectorStandard,
    commands: commandsOf(connectorKeys),
    shown: (token) => token,
    copied: (token) => mcpCommand(window.location.origin, token),
    copyLabel: '複製連線指令',
    copiedText: '已複製 Claude Code 的連線指令，貼到終端機執行',
    lost: '用它連線的工具就不能再讀寫',
    hints: {
      vim: 'o 新增權杖 · i 改名 · x 切換記帳 · dd 撤銷 · :w 儲存 · ? 快捷鍵',
      standard: '點名稱改名 · 點「可以記帳」切換 · 右鍵更多動作 · 改完自動儲存',
      visual: 'x 切換記帳 · d 撤銷 · ? 快捷鍵',
    },
  },
  phone: {
    pane: 'phone',
    label: '手機通知的權杖',
    keys: phoneTokenKeys,
    standard: phoneTokenStandard,
    commands: commandsOf(phoneTokenKeys),
    shown: phoneHeader,
    copied: phoneHeader,
    copyLabel: '複製標頭的值',
    copiedText:
      '已複製，貼到 MacroDroid 的 HTTP Request，標頭 Authorization 的值',
    lost: '用它的手機就不能再傳通知',
    hints: {
      vim: 'o 新增權杖 · i 改名 · dd 撤銷 · :w 儲存 · ? 快捷鍵',
      standard: '點名稱改名 · 右鍵更多動作 · 改完自動儲存',
      visual: 'd 撤銷 · ? 快捷鍵',
    },
  },
}

export function TokenGrid({
  purpose,
  tokens,
  keymap,
  reload,
  onSaved,
  onQuit,
}: {
  /** Which page it is: it shows and makes the tokens for this only. */
  purpose: TokenPurpose
  /** The caller's tokens and connections, as last loaded. */
  tokens: Array<AccessToken>
  keymap: Keymap
  /** Fetches them again (after another tab's change). */
  reload: () => Promise<Array<AccessToken>>
  /** After a save: all of them as they are now, for the next visit. */
  onSaved: (tokens: Array<AccessToken>) => void
  onQuit: () => void
}) {
  const page = pages[purpose]
  const columns = tokenColumns[purpose]
  const standard = useStandardMode()
  const [room, setRoom] = useState(0)
  const layout = layoutOf(purpose, room, standard ? STANDARD_GUTTER : GUTTER)
  const [lines, setLines] = useState<Array<TokenLine>>(() =>
    tokenLines(tokens, purpose),
  )
  const [cursor, setCursor] = useState({ row: 0, col: 0 })
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(null)
  const [problems, setProblems] = useState<Map<string, string>>(new Map())
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [help, setHelp] = useState(false)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [caretPoint, setCaretPoint] = useState<{
    x: number
    y: number
  } | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  /** Tokens made on this page, shown until it is left (only now known). */
  const [secrets, setSecrets] = useState<Map<string, string>>(new Map())
  /** The token whose command was just copied, for the button's tick. */
  const [copied, setCopied] = useState<string | null>(null)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLElement>(null)
  const history = useRef<{
    undo: Array<Array<TokenLine>>
    redo: Array<Array<TokenLine>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const commandIds = useRef<Array<string> | null>(null)
  const opened = useRef<{ id: string; from: typeof cursor } | null>(null)
  const tickFrom = useRef(0)
  const tried = useRef('')
  const latest = useRef(lines)
  /** Ids revoked for good: an undo cannot bring a token back. */
  const revoked = useRef<Set<string>>(new Set())

  const scroll = useGridScroll(scrollRef, { line: cursor.row })
  const states = lines.map(tokenStatus)
  const dirty = states.filter((s) => s !== 'clean').length
  const current = lines.at(cursor.row)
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
    latest.current = lines
  }, [lines])

  // Standard mode saves as it goes (ADR-155): the line being typed in and
  // lines with problems wait; the same changes are not tried twice.
  useEffect(() => {
    if (!standard || saving || mode === 'command') return
    const except = mode === 'insert' ? (current?.id ?? null) : null
    const waiting = lines.filter(
      (l, i) => states[i] !== 'clean' && l.id !== except,
    )
    if (waiting.length === 0) return
    const signature = JSON.stringify(waiting)
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // ---------- buffer changes

  function change(next: Array<TokenLine>) {
    history.current.undo.push(lines)
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    setLines(next)
  }

  function clearProblems(ids: Iterable<string>) {
    const rest = new Map(problems)
    let any = false
    for (const id of ids) any = rest.delete(id) || any
    if (any) setProblems(rest)
  }

  /** A step of the history laid over what is saved; revoked tokens stay gone. */
  function restore(step: Array<TokenLine>): Array<TokenLine> {
    const over = standard ? rebaseLines(step, lines) : step
    return over.filter((l) => l.base || !revoked.current.has(l.id))
  }

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(lines)
    const back = restore(prev)
    say(
      back.length < (standard ? rebaseLines(prev, lines) : prev).length
        ? '已復原；撤銷的權杖不能復原，需要的話新增一個'
        : '已復原',
    )
    setLines(back)
    setCursor((c) => ({ ...c, row: clamp(c.row, back.length) }))
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(lines)
    const forth = restore(next)
    say('已重做')
    setLines(forth)
    setCursor((c) => ({ ...c, row: clamp(c.row, forth.length) }))
  }

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plainWords(text) : text, tone })
  }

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
    return lines.slice(from, to + 1).map((l) => l.id)
  }

  function linesOf(ids: Array<string>): Array<TokenLine> {
    const set = new Set(ids)
    return lines.filter((l) => set.has(l.id))
  }

  /** The ticked lines (standard mode), else the selection, else the cursor's line. */
  function targetIds(): Array<string> {
    if (standard && ticked.size > 0)
      return lines.filter((l) => ticked.has(l.id)).map((l) => l.id)
    if (selection) return idsIn(selection)
    return current ? [current.id] : []
  }

  // ---------- operations on lines by id (ADR-154)

  /** `o`: a new token, its name open. */
  function addToken(at = lines.length === 0 ? 0 : cursor.row + 1) {
    const line = newTokenLine(crypto.randomUUID(), purpose)
    const index = Math.max(0, Math.min(at, lines.length))
    change(lines.toSpliced(index, 0, line))
    opened.current = { id: line.id, from: cursor }
    setCursor({ row: index, col: nameCol })
    setEdit('')
    setCaretPoint(null)
    setMode('insert')
    const example = tokenExamples[purpose]
    tell(
      `替權杖取個名稱，例如 ${example}；Enter 之後 :w 產生`,
      `替權杖取個名稱，例如 ${example}；按 Enter 產生`,
    )
  }

  /** A new line left without a name goes away again. */
  function dropOpened(): boolean {
    const o = opened.current
    opened.current = null
    if (!o || !current || current.id !== o.id) return false
    if (edit.trim() !== '' || current.base || current.name) return false
    history.current.undo.pop()
    const next = lines.filter((l) => l.id !== o.id)
    setLines(next)
    setCursor({ row: clamp(o.from.row, next.length), col: o.from.col })
    setMode('normal')
    say('已取消新增')
    return true
  }

  /**
   * Marks saved tokens to be revoked (`dd`), or takes the mark off when
   * all are marked; new ones simply go.
   */
  function deleteLines(ids: Array<string>) {
    const targets = linesOf(ids)
    if (targets.length === 0) return
    setTicked(new Set())
    if (targets.every((t) => t.deleted)) {
      const back = new Set(ids)
      change(lines.map((l) => (back.has(l.id) ? { ...l, deleted: false } : l)))
      return say(`已取消撤銷 ${targets.length} 個`)
    }
    const gone = new Set(targets.filter((t) => !t.base).map((t) => t.id))
    const mark = new Set(targets.filter((t) => t.base).map((t) => t.id))
    const next = lines
      .filter((l) => !gone.has(l.id))
      .map((l) => (mark.has(l.id) ? { ...l, deleted: true } : l))
    change(next)
    clearProblems(gone)
    setCursor((c) => ({ ...c, row: clamp(c.row, next.length) }))
    if (mark.size === 0) return say(`已取消新增 ${gone.size} 個`)
    tell(
      `${mark.size} 個會在 :w 時撤銷，${page.lost}；再 dd 取消`,
      `已撤銷 ${mark.size} 個，${page.lost}`,
    )
  }

  /** `x`: lets the tokens write, or only read (all the same way). */
  function toggleWrite(ids: Array<string>) {
    const targets = linesOf(ids).filter((l) => !l.deleted)
    if (targets.length === 0)
      return tell('撤銷中的不能改；再 dd 取消撤銷', '撤銷中的不能改', 'error')
    const write = !targets.every((l) => l.write)
    const set = new Set(targets.map((l) => l.id))
    change(lines.map((l) => (set.has(l.id) ? { ...l, write } : l)))
    clearProblems(set)
    const who =
      targets.length === 1
        ? targets[0].name.trim() || '新權杖'
        : `${targets.length} 個`
    tell(
      `${who}：${tokenAccessText(write)}（:w 儲存）`,
      `${who}：${tokenAccessText(write)}`,
    )
  }

  /** `yy`: the token as it is pasted (a Claude Code command, a phone's header), while it is known. */
  async function copySecret(line: TokenLine | undefined) {
    if (!line) return
    const token = secrets.get(line.id)
    if (!token)
      return say(
        isOAuthLine(line)
          ? '連線是用 OAuth 授權的，沒有權杖可以複製'
          : '權杖只在建立時顯示一次；需要的話新增一個',
        'error',
      )
    try {
      await navigator.clipboard.writeText(page.copied(token))
      setCopied(line.id)
      say(page.copiedText)
    } catch {
      say('無法寫入剪貼簿；請手動選取上面的權杖', 'error')
    }
  }

  // ---------- cells

  function startEdit(index: number, clear = false) {
    const line = lines.at(index)
    if (!line) return tell('還沒有權杖，按 o 新增一個', '還沒有權杖')
    if (line.deleted)
      return tell(
        '這個將撤銷；再 dd 取消撤銷',
        '這個已撤銷，按 Ctrl-Z 復原',
        'error',
      )
    setCursor({ row: index, col: nameCol })
    setEdit(clear ? '' : line.name)
    setMode('insert')
  }

  /** Enter or `i` on a cell: the name is typed, 可以記帳 switched; the rest say what they are. */
  function actOnCell(index: number, col: number, clear = false) {
    const c = columns[col]
    const line = lines.at(index)
    if (c === 'name') return startEdit(index, clear)
    if (c === 'write' && line) return toggleWrite([line.id])
    if (c === 'kind')
      return say(
        line && isOAuthLine(line)
          ? '這是用 OAuth 授權的連線'
          : '權杖是自己建立、填到 MCP 工具裡用的',
      )
    say('建立和使用的日期是記錄下來的，不能修改')
  }

  function commitName(text: string): boolean {
    if (!current) return false
    opened.current = null
    const name = text.trim()
    if (name !== current.name) {
      change(lines.with(cursor.row, { ...current, name }))
      clearProblems([current.id])
    }
    setMessage(null)
    return true
  }

  function leaveCell(): boolean {
    if (mode !== 'insert') return true
    if (dropOpened()) return true
    commitName(edit)
    setMode('normal')
    return true
  }

  // ---------- saving

  /**
   * Saves the lines changed (:w). Standard mode leaves out `except`, the
   * line being typed in, and lines with problems.
   */
  async function save(except: string | null = null): Promise<boolean> {
    const found = new Map<string, string>()
    for (const l of lines) {
      if (l.id === except || tokenStatus(l) === 'clean') continue
      const p = tokenProblem(l)
      if (p) found.set(l.id, p)
    }
    if (found.size > 0) {
      setProblems(found)
      if (!standard) {
        const first = lines.findIndex((l) => found.has(l.id))
        setCursor({ row: first, col: nameCol })
        say(
          `${found.size} 個有問題，沒有儲存：${found.get(lines[first].id)}`,
          'error',
        )
        return false
      }
    }
    const sending = lines.filter(
      (l) => l.id !== except && !found.has(l.id) && tokenStatus(l) !== 'clean',
    )
    if (sending.length === 0) {
      if (!standard && found.size === 0) say('沒有需要儲存的變更')
      return found.size === 0
    }
    const sent = new Map(sending.map((l) => [l.id, JSON.stringify(l)]))
    setSaving(true)
    try {
      const { data, error, response } = await api.POST('/me/tokens/batch', {
        body: tokenBatch(sending),
      })
      if (response.status === 422 && error && 'errors' in error) {
        const fromServer = new Map<string, string>()
        for (const p of error.errors)
          fromServer.set(
            p.id,
            tokenProblemMessages[p.code] ?? errorCodeMessage(p.code),
          )
        setProblems(fromServer)
        say(`${fromServer.size} 個有問題，沒有儲存`, 'error')
        return false
      }
      if (!data) {
        say('儲存失敗，請稍後再試', 'error')
        return false
      }
      for (const l of sending) if (l.deleted) revoked.current.add(l.id)
      const left = latest.current.filter(
        (l) =>
          tokenStatus(l) !== 'clean' && sent.get(l.id) !== JSON.stringify(l),
      )
      const next = mergeSaved(data.tokens, purpose, left)
      setLines(next)
      onSaved(data.tokens)
      setProblems(found)
      setCursor((c) => {
        const at = latest.current[c.row]?.id
        const i = next.findIndex((l) => l.id === at)
        return { ...c, row: i >= 0 ? i : clamp(c.row, next.length) }
      })
      if (!standard) history.current = { undo: [], redo: [] }
      if (data.created.length > 0) {
        setSecrets((m) => {
          const more = new Map(m)
          for (const c of data.created) more.set(c.id, c.token)
          return more
        })
        // A new token is shown this once, and goes to the clipboard.
        const first = data.created[0]
        try {
          await navigator.clipboard.writeText(page.copied(first.token))
          setCopied(first.id)
        } catch {
          // The token is shown above the grid to copy by hand.
        }
      }
      const gone = sending.filter((l) => l.deleted).length
      const made = data.created.length
      const done = [
        made ? `${made} 個新權杖（已複製，權杖只顯示這一次）` : '',
        gone ? `撤銷 ${gone} 個` : '',
        sending.length - made - gone ? '設定' : '',
      ]
        .filter(Boolean)
        .join('、')
      if (standard) setSavedAt(Date.now())
      if (!standard || made || gone) say(`已儲存：${done}`)
      return true
    } catch {
      say('無法連線至伺服器', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function discard() {
    const fresh = tokenLines(await reload(), purpose)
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
    if (cmd === 'w') await save()
    else if (cmd === 'wq' || cmd === 'x') {
      if (await save()) onQuit()
    } else if (cmd === 'q') {
      if (dirty > 0)
        say(`還有 ${dirty} 個未儲存（:w 儲存，:q! 放棄並離開）`, 'error')
      else onQuit()
    } else if (cmd === 'q!') onQuit()
    else if (cmd === 'e!') await discard()
    else if (
      purpose === 'connector' &&
      (cmd === 'write' || cmd === 'readonly')
    ) {
      const set = linesOf(ids).filter(
        (l) => !l.deleted && l.write !== (cmd === 'write'),
      )
      if (set.length === 0) say('沒有改變')
      else toggleWrite(set.map((l) => l.id))
    } else if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^\d+$/.test(cmd)) moveTo(Number(cmd) - 1, cursor.col)
    else if (cmd) say(`不認得的指令：${cmd}`, 'error')
  }

  // ---------- keys

  function startVisual() {
    if (lines.length === 0) return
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
    if (p.op) {
      const op = p.op + k
      if (op === 'dd') return done(() => deleteLines(counted))
      if (op === 'yy') return done(() => void copySecret(current))
      if (op === 'gg')
        return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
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
        // A phone's token has nothing to switch.
        if (purpose === 'phone') break
        return done(() => {
          toggleWrite(selection ? idsIn(selection) : counted)
          if (visual) setMode('normal')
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
            if (selection) deleteLines(idsIn(selection))
            setMode('normal')
          })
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
      case 'y':
        pending.current = { count: p.count, op: k }
        return true
      case 'i':
      case 'a':
      case '<CR>':
      case '<F2>':
        return done(() => actOnCell(cursor.row, cursor.col))
      case 'c':
      case 's':
        return done(() => startEdit(cursor.row, true))
      case 'o':
        return done(() => addToken())
      case 'O':
        return done(() => addToken(cursor.row))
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
    switch (k) {
      case '<CR>':
      case '<Tab>':
      case '<S-Tab>':
        if (dropOpened()) return true
        if (commitName(edit)) setMode('normal')
        return true
      case '<Esc>':
        if (dropOpened()) return true
        if (commitName(edit)) setMode('normal')
        return true
      case '<C-c>':
        if (dropOpened()) return true
        setMode('normal')
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (commitName(edit)) {
          setMode('normal')
          void save()
        }
        return true
      default:
        if ([...k].length === 1) {
          setEdit((e) => e + k)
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
    setTicked(new Set(lines.slice(lo, hi + 1).map((l) => l.id)))
  }

  function toggleTick(index: number) {
    const line = lines.at(index)
    if (!line) return
    const next = new Set(ticked)
    if (next.has(line.id)) next.delete(line.id)
    else next.add(line.id)
    setTicked(next)
    tickFrom.current = index
  }

  /** A click on a cell: standard mode edits the name or switches 可以記帳 at once. */
  function pickCell(
    index: number,
    col: number,
    click: {
      enter: boolean
      extend: boolean
      toggle: boolean
      x: number
      y: number
    },
  ) {
    if (!leaveCell()) return
    if (standard) {
      setCursor({ row: index, col })
      if (click.extend) return tickRange(tickFrom.current, index)
      if (click.toggle) return toggleTick(index)
      tickFrom.current = index
      if (col === nameCol) setCaretPoint({ x: click.x, y: click.y })
      return actOnCell(index, col)
    }
    if (click.extend) {
      if (mode !== 'visual') setAnchor(cursor.row)
      setMode('visual')
      setCursor({ row: index, col })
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
          setTicked(new Set(lines.map((l) => l.id)))
          return true
        case 's':
          tried.current = ''
          void save()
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
      case 'Tab':
        moveTo(
          cursor.row,
          cursor.col + (e.shiftKey && e.key === 'Tab' ? -1 : 1),
        )
        return true
      case 'ArrowLeft':
        moveTo(cursor.row, cursor.col - 1)
        return true
      case 'Enter':
      case 'F2':
        setCaretPoint(null)
        actOnCell(cursor.row, cursor.col)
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
        commandIds.current = ticked.size > 0 ? targetIds() : null
        setCommand('')
        setMode('command')
        return true
    }
    // Typing a character on the name starts renaming with it.
    if ([...e.key].length === 1 && cursor.col === nameCol) {
      setCaretPoint(null)
      startEdit(cursor.row, true)
      setEdit(e.key)
      return true
    }
    return false
  }

  function standardEditKey(e: React.KeyboardEvent): boolean {
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      if (commitName(edit)) {
        setMode('normal')
        tried.current = ''
        void save()
      }
      return true
    }
    if (ctrl || e.altKey) return false
    switch (e.key) {
      case 'Enter':
      case 'Tab':
        runInsert('<CR>')
        return true
      case 'Escape':
        return runInsert('<C-c>')
    }
    return false
  }

  /** The context menu opens on a line: on the ticked ones if it is one of them. */
  function onContextLine(e: React.MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-row-id]')
    const index = el ? lines.findIndex((l) => l.id === el.dataset.rowId) : -1
    if (index < 0) return
    if (!leaveCell()) return
    if (standard) {
      if (!ticked.has(lines[index].id)) setTicked(new Set())
    } else if (mode === 'visual') {
      if (selection && index >= selection.from && index <= selection.to) return
      setMode('normal')
    }
    setCursor((c) => ({ ...c, row: index }))
  }

  function lineMenu() {
    const ids = targetIds()
    const chosen = linesOf(ids)
    const live = chosen.filter((l) => !l.deleted)
    const one = chosen.length === 1 ? chosen[0] : null
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') setMode('normal')
      void run()
    }
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    const count = chosen.length > 1 ? ` ${chosen.length} 個` : ''
    return (
      <ContextMenuContent
        className="w-60"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (mode !== 'insert' && mode !== 'command')
            gridRef.current?.focus({ preventScroll: true })
        }}
      >
        <ContextMenuItem onSelect={act(() => addToken())}>
          新增權杖{keys('o')}
        </ContextMenuItem>
        {one && !one.deleted && (
          <ContextMenuItem
            onSelect={act(() => {
              setCaretPoint(null)
              startEdit(lines.indexOf(one))
            })}
          >
            改名稱{keys('i', 'Enter')}
          </ContextMenuItem>
        )}
        {purpose === 'connector' && live.length > 0 && (
          <ContextMenuItem onSelect={act(() => toggleWrite(ids))}>
            {live.every((l) => l.write) ? '改成只能讀取' : '允許記帳'}
            {count}
            {keys('x')}
          </ContextMenuItem>
        )}
        {one && !isOAuthLine(one) && (
          <ContextMenuItem
            disabled={!secrets.has(one.id)}
            onSelect={act(() => copySecret(one))}
          >
            {page.copyLabel}
            {keys('yy')}
          </ContextMenuItem>
        )}
        {chosen.length > 0 && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant={live.length === 0 ? 'default' : 'destructive'}
              onSelect={act(() => deleteLines(ids))}
            >
              {live.length === 0
                ? '取消撤銷'
                : chosen.every((l) => !l.base)
                  ? '取消新增'
                  : '撤銷'}
              {count}
              {keys('dd', 'Delete')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    )
  }

  const feed = useKeyFeed(keymap, page.pane, (k) => {
    if (mode === 'insert') return runInsert(k)
    if (mode === 'command') return runCommandKey(k)
    return runNormal(k)
  })

  // ---------- render

  const shown = lines.filter((l) => secrets.has(l.id) && !l.deleted)
  const problem = current ? problems.get(current.id) : undefined
  const line =
    mode === 'command'
      ? null
      : (message ??
        (problem ? { text: problem, tone: 'error' as const } : null))

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {shown.length > 0 && (
        <div className="space-y-2 rounded-md border border-kraft/60 bg-kraft/10 px-3 py-2 text-sm">
          <p className="text-xs text-kraft-ink">
            新的權杖只會顯示這一次，離開這一頁就看不到了
            {purpose === 'phone'
              ? '；貼到 MacroDroid 的 HTTP Request，標頭 Authorization 的值。'
              : '；連線指令已複製到剪貼簿。'}
          </p>
          {shown.map((l) => (
            <div key={l.id} className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 font-medium">{l.name}</span>
              <code className="min-w-0 truncate font-mono text-xs">
                {page.shown(secrets.get(l.id) ?? '')}
              </code>
              <button
                type="button"
                className="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs hover:bg-accent"
                onMouseDown={(e) => {
                  e.preventDefault()
                  if (e.button === 0) void copySecret(l)
                }}
              >
                {copied === l.id ? (
                  <CheckIcon className="size-3.5 text-positive" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
                {page.copyLabel}
              </button>
            </div>
          ))}
        </div>
      )}
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          addLabel="新增權杖"
          onAdd={() => {
            if (leaveCell()) addToken()
          }}
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="個"
          actions={[
            ...(purpose === 'connector'
              ? [{ label: '切換記帳', run: () => toggleWrite(targetIds()) }]
              : []),
            {
              label: '撤銷',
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
        aria-label={page.label}
        aria-rowcount={lines.length}
        data-pane={page.pane}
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
                              : new Set(lines.map((l) => l.id)),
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
                        c === 'write' && 'justify-center',
                      )}
                    >
                      {tokenLabels[c]}
                    </span>
                  ))}
                </div>

                {lines.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    {purpose === 'phone'
                      ? '還沒有手機在傳通知。'
                      : '還沒有權杖或連線。用 OAuth 連線的工具允許後會出現在這裡；要用權杖連線的，'}
                    {standard ? (
                      '按「新增權杖」'
                    ) : (
                      <>
                        按{' '}
                        <kbd className="font-mono text-foreground">o</kbd>{' '}
                      </>
                    )}
                    新增一個。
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

                  {lines.map((l, index) => (
                    <TokenRow
                      key={l.id}
                      line={l}
                      columns={columns}
                      index={index}
                      layout={layout}
                      problem={problems.get(l.id)}
                      ticked={standard ? ticked.has(l.id) : null}
                      onTick={(shift) => {
                        if (!leaveCell()) return
                        if (shift) tickRange(tickFrom.current, index)
                        else toggleTick(index)
                      }}
                      onWrite={() => {
                        if (!leaveCell()) return
                        setCursor({ row: index, col: columns.indexOf('write') })
                        toggleWrite([l.id])
                        gridRef.current?.focus({ preventScroll: true })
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
                        left: layout.lefts.name,
                        width: layout.widths.name,
                      }}
                    >
                      <CellEditor
                        inputRef={inputRef}
                        value={edit}
                        label={tokenLabels.name}
                        width={layout.widths.name}
                        options={[]}
                        pick={-1}
                        caretPoint={caretPoint}
                        onChange={setEdit}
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
                        onChoose={() => undefined}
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
        extra={page.standard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={page.keys}
      />

      <div className="flex h-8 shrink-0 items-center font-mono text-sm">
        {mode === 'command' ? (
          <CommandLine
            value={command}
            onChange={setCommand}
            onKeyDown={feed.onTextKeyDown}
            commands={page.commands}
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
                ? `已選 ${selection.to - selection.from + 1} 個 · ${page.hints.visual}`
                : standard
                  ? page.hints.standard
                  : page.hints.vim
            }
          />
        )}
      </div>
    </div>
  )
}

function TokenRow({
  line,
  columns,
  index,
  layout,
  problem,
  ticked,
  onTick,
  onWrite,
  onPick,
}: {
  line: TokenLine
  columns: Array<TokenColumn>
  index: number
  layout: Layout
  problem: string | undefined
  /** Standard mode's tick box: whether it is ticked; null in Vim mode. */
  ticked: boolean | null
  onTick: (shift: boolean) => void
  onWrite: () => void
  onPick: (
    col: number,
    click: {
      enter: boolean
      extend: boolean
      toggle: boolean
      x: number
      y: number
    },
  ) => void
}) {
  const state = tokenStatus(line)
  const marker = problem
    ? '!'
    : { clean: '', new: '+', changed: '~', deleted: '-' }[state]
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  const oauth = isOAuthLine(line)
  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      data-row-id={line.id}
      data-line={index}
      className={cn(
        'absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
        line.deleted && 'text-muted-foreground line-through',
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
        if (!target) return
        e.preventDefault()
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
      {columns.map((c, col) => {
        switch (c) {
          case 'name':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, problem && 'text-destructive')}
              >
                {line.name ? (
                  <span className="truncate">{line.name}</span>
                ) : (
                  <span className="text-muted-foreground/60">名稱</span>
                )}
              </span>
            )
          case 'kind':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'gap-1.5 text-muted-foreground')}
              >
                {oauth ? (
                  <PlugIcon className="size-3.5 shrink-0" />
                ) : (
                  <KeyRoundIcon className="size-3.5 shrink-0" />
                )}
                <span className="truncate">{tokenCellText(line, c)}</span>
              </span>
            )
          case 'write':
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'justify-center')}
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (e.button === 0 && !line.deleted) onWrite()
                }}
              >
                <Checkbox
                  aria-label={line.write ? '可以記帳' : '只能讀取'}
                  checked={line.write}
                  disabled={line.deleted}
                  onClick={(e) => e.preventDefault()}
                  onKeyDown={(e) => e.preventDefault()}
                  tabIndex={-1}
                />
              </span>
            )
          default:
            return (
              <span
                key={c}
                data-col={col}
                className={cn(cell, 'font-mono text-xs text-muted-foreground')}
              >
                {tokenCellText(line, c)}
                {state === 'new' && c === 'created' && (
                  <span className="font-sans">儲存後產生</span>
                )}
              </span>
            )
        }
      })}
    </div>
  )
}
