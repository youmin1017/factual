import { Link, useNavigate } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowUpRightIcon } from 'lucide-react'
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
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '#/components/ui/tooltip'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { gridLayout } from '#/lib/grid-layout'
import { movePane, windowDirection } from '#/lib/panes'
import {
  isNotificationChanged,
  notificationBatches,
  notificationCellText,
  notificationColumns,
  notificationLabels,
  notificationLines,
  notificationLink,
  notificationProblemMessages,
  receivedText,
  recordHint,
  stepOf,
  stepped,
  toggleDismissed,
  unlinkNotifications,
  wantsOf,
} from '#/lib/phone-notifications'
import { useStandardMode } from '#/lib/preferences'
import { plainWords } from '#/lib/standard'
import { cn } from '#/lib/utils'
import {
  KeyHelp,
  notificationKeys,
  notificationStandard,
} from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import { usePeek } from '../register/use-peek'
import type { Key, Keymap } from '#/lib/keymap'
import type {
  BudgetsById,
  NotificationColumn,
  NotificationLine,
  PhoneNotification,
  Step,
  Want,
  Wants,
} from '#/lib/phone-notifications'

// The 手機通知 page's grid (ADR-243): a notification a line, in full in a
// popover under the mouse or with K (ADR-247). Nothing is typed here: `dd` deletes or brings back, and
// `gx` opens the transaction one was recorded on. What waits for :w is kept
// beside the notifications by id, so new ones appear meanwhile; the cursor
// and the selection keep to their notifications by id too. Lines mean what
// `src/lib/phone-notifications.ts` says.

const ROW_HEIGHT = 32
const GUTTER = 28
const STANDARD_GUTTER = 52
const widths: Record<NotificationColumn, number> = {
  received: 104,
  app: 130,
  title: 160,
  text: 320,
  record: 200,
}
const narrowest: Partial<Record<NotificationColumn, number>> = {
  app: 96,
  title: 110,
  text: 200,
  record: 150,
}
/** How the room past the columns' widths is shared out. */
const stretch: Partial<Record<NotificationColumn, number>> = {
  app: 0.05,
  title: 0.15,
  text: 0.65,
  record: 0.15,
}

type Mode = 'normal' | 'visual' | 'command'

interface Message {
  text: string
  tone: 'info' | 'error'
}

/** A line the cursor or the selection's other end is on; `row` once it is gone. */
interface Place {
  id: string | null
  row: number
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(notificationKeys)

// ---------- drafts (ADR-043)

const DRAFT_VERSION = 1

function readDraft(key: string): Wants {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? 'null') as {
      version?: number
      wants?: Array<[string, Want]>
    } | null
    return parsed?.version === DRAFT_VERSION && Array.isArray(parsed.wants)
      ? new Map(parsed.wants)
      : new Map()
  } catch {
    return new Map()
  }
}

function writeDraft(key: string, wants: Wants): void {
  try {
    if (wants.size === 0) localStorage.removeItem(key)
    else
      localStorage.setItem(
        key,
        JSON.stringify({ version: DRAFT_VERSION, wants: [...wants] }),
      )
  } catch {
    // Drafts are a convenience (ADR-043).
  }
}

export function NotificationGrid({
  userId,
  items,
  budgets,
  keymap,
  match,
  filtered,
  filterInput,
  reload,
  onQuit,
}: {
  userId: string
  /** Every notification kept, newest first; new ones may come at any time. */
  items: Array<PhoneNotification>
  budgets: BudgetsById
  keymap: Keymap
  /** Which are shown: the filter's (`/`), else all but the deleted. */
  match: (n: PhoneNotification) => boolean
  /** Whether a filter is on. */
  filtered: boolean
  /** The filter bar's field, which `/` goes to. */
  filterInput: React.RefObject<HTMLInputElement | null>
  /** Fetches the notifications again. */
  reload: () => Promise<Array<PhoneNotification>>
  onQuit: () => void
}) {
  const standard = useStandardMode()
  const navigate = useNavigate()
  const [room, setRoom] = useState(0)
  const layout = gridLayout({
    columns: notificationColumns,
    widths,
    narrowest,
    stretch,
    gutter: standard ? STANDARD_GUTTER : GUTTER,
    room,
  })
  const key = `factual:phone-notifications:${userId}`
  const [wants, setWants] = useState(() => readDraft(key))
  const [cursor, setCursor] = useState<Place>({ id: null, row: 0 })
  const [anchor, setAnchor] = useState<Place>({ id: null, row: 0 })
  const [mode, setMode] = useState<Mode>('normal')
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(() =>
    notificationLines(items, wants).some(isNotificationChanged)
      ? { text: '已還原上次未儲存的變更', tone: 'info' }
      : null,
  )
  const [problems, setProblems] = useState<Map<string, string>>(new Map())
  const [saving, setSaving] = useState(false)
  const [help, setHelp] = useState(false)
  /** The notification K shows in full. */
  const [peek, setPeek] = usePeek()
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [savedAt, setSavedAt] = useState<number | null>(null)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const history = useRef<{ undo: Array<Step>; redo: Array<Step> }>({
    undo: [],
    redo: [],
  })
  const pending = useRef({ count: '', op: '' })
  const commandIds = useRef<Array<string> | null>(null)
  const tickFrom = useRef<Place>({ id: null, row: 0 })
  const tried = useRef('')

  const all = notificationLines(items, wants)
  const lines = all.filter((l) => match(l.base))
  const dirty = all.filter(isNotificationChanged).length
  const row = rowOf(cursor)
  const current = lines.at(row)
  const from = rowOf(anchor)
  const selection =
    mode === 'visual'
      ? { from: Math.min(from, row), to: Math.max(from, row) }
      : null

  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  })
  const scroll = useGridScroll(scrollRef, {
    line: row,
    scrollTo: (top) => virtualizer.scrollToOffset(top),
    missing: () => virtualizer.scrollToIndex(row, { align: 'auto' }),
  })
  useEffect(() => {
    setEditorStatus({ mode, dirty, standard })
  }, [mode, dirty, standard])
  useEffect(() => () => setEditorStatus(null), [])
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setRoom(el.clientWidth))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (mode === 'normal' && !help)
      gridRef.current?.focus({ preventScroll: true })
  }, [mode, help])
  useEffect(() => writeDraft(key, wants), [key, wants])

  // Standard mode saves as it goes (ADR-155); the same changes are not
  // tried twice.
  useEffect(() => {
    if (!standard || saving || mode === 'command' || dirty === 0) return
    const signature = JSON.stringify([...wantsOf(all)])
    if (signature === tried.current) return
    tried.current = signature
    void save()
  })

  // ---------- lines

  function clamp(at: number) {
    return Math.max(0, Math.min(at, lines.length - 1))
  }

  /** Where a line is now: new ones may have come above it. */
  function rowOf(place: Place): number {
    const at = place.id ? lines.findIndex((l) => l.id === place.id) : -1
    return at >= 0 ? at : clamp(place.row)
  }

  function placeAt(at: number): Place {
    const to = clamp(at)
    return { id: lines.at(to)?.id ?? null, row: to }
  }

  function moveTo(at: number) {
    setCursor(placeAt(at))
  }

  function idsIn(range: { from: number; to: number }): Array<string> {
    return lines.slice(range.from, range.to + 1).map((l) => l.id)
  }

  /** The ticked lines (standard mode), else the selection, else the cursor's line. */
  function targetIds(): Array<string> {
    if (standard && ticked.size > 0)
      return lines.filter((l) => ticked.has(l.id)).map((l) => l.id)
    if (selection) return idsIn(selection)
    return current ? [current.id] : []
  }

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plainWords(text) : text, tone })
  }

  // ---------- buffer changes

  /** Lays the lines given over the others; what they were is a step. */
  function put(next: Array<NotificationLine>) {
    const byId = new Map(next.map((l) => [l.id, l]))
    setWants(wantsOf(all.map((l) => byId.get(l.id) ?? l)))
    setProblems((p) => new Map([...p].filter(([id]) => !byId.has(id))))
  }

  function change(next: Array<NotificationLine>) {
    const ids = new Set(next.map((l) => l.id))
    history.current.undo.push(stepOf(all.filter((l) => ids.has(l.id))))
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    put(next)
  }

  function step(back: boolean) {
    const { undo, redo } = history.current
    const last = (back ? undo : redo).pop()
    if (!last) return say(back ? '已經是最早的狀態' : '已經是最新的狀態')
    ;(back ? redo : undo).push(stepOf(all.filter((l) => last.has(l.id))))
    const next = stepped(all, last)
    const moved = next.some((l, i) => l !== all[i])
    put(next.filter((l) => last.has(l.id)))
    if (!moved) return say('取消的記帳不能復原，請 Claude 再記一次', 'error')
    say(back ? '已復原' : '已重做')
  }

  // ---------- operations on lines by id (ADR-154)

  /** `dd`, `x`: the lines are deleted, or wait again when none of them waits. */
  function dismiss(ids: Array<string>) {
    const set = new Set(ids)
    const next = toggleDismissed(all.filter((l) => set.has(l.id)))
    setTicked(new Set())
    if (typeof next === 'string') return say(next, 'error')
    change(next)
    say(
      next[0].status === 'dismissed'
        ? `刪除 ${next.length} 則（:w 儲存）`
        : `恢復 ${next.length} 則（:w 儲存）`,
    )
  }

  /** `:unlink`: the lines wait again, their transactions staying. */
  function unlink(ids: Array<string>) {
    const set = new Set(ids)
    const next = unlinkNotifications(all.filter((l) => set.has(l.id)))
    setTicked(new Set())
    if (typeof next === 'string') return say(next, 'error')
    change(next)
    say(
      next[0].status === 'waiting'
        ? `${next.length} 則取消記帳，交易留著（:w 儲存）`
        : `${next.length} 則維持已記帳`,
    )
  }

  /** `gx`: the register the notification was recorded in, filtered to it. */
  function openTransaction(line = current) {
    if (!line) return say('還沒有收到通知', 'error')
    const to = notificationLink(line.base)
    if (!to)
      return say(
        line.base.status === 'recorded'
          ? recordHint(line, budgets)
          : '這則還沒有記帳',
        'error',
      )
    void navigate({
      to: '/b/$budgetId/accounts/$accountId',
      params: { budgetId: to.budgetId, accountId: to.accountId },
      search: { q: to.q },
    })
  }

  // ---------- saving

  async function save(): Promise<boolean> {
    if (dirty === 0) {
      if (!standard) say('沒有需要儲存的變更')
      return true
    }
    setSaving(true)
    try {
      for (const body of notificationBatches(all)) {
        const { error, response } = await api.POST(
          '/phone-notifications/batch',
          { body },
        )
        if (response.status === 422 && error && 'errors' in error) {
          const found = new Map<string, string>()
          for (const p of error.errors)
            found.set(
              p.id,
              notificationProblemMessages[p.code] ?? errorCodeMessage(p.code),
            )
          // One recorded or deleted meanwhile no longer waits to be changed.
          await reload()
          setProblems(found)
          say(
            `${found.size} 則有問題，沒有儲存：${[...found.values()][0]}`,
            'error',
          )
          return false
        }
        if (error) {
          say(apiErrorMessage(error), 'error')
          return false
        }
      }
      // What was saved is what the notifications now say.
      await reload()
      setProblems(new Map())
      if (standard) setSavedAt(Date.now())
      else {
        history.current = { undo: [], redo: [] }
        say(`已儲存 ${dirty} 則`)
      }
      return true
    } catch {
      say('無法連線至伺服器', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function runCommand(raw: string) {
    const cmd = raw.trim()
    const ids = commandIds.current ?? targetIds()
    commandIds.current = null
    setMode('normal')
    setCommand('')
    if (cmd === 'w') await save()
    else if (cmd === 'wq' || cmd === 'x') {
      if (await save()) onQuit()
    } else if (cmd === 'q') {
      if (dirty > 0)
        say(`還有 ${dirty} 則未儲存（:w 儲存，:q! 放棄並離開）`, 'error')
      else onQuit()
    } else if (cmd === 'q!') {
      writeDraft(key, new Map())
      setWants(new Map())
      onQuit()
    } else if (cmd === 'e' || cmd === 'e!') {
      try {
        await reload()
      } catch (e) {
        return say(apiErrorMessage(e), 'error')
      }
      if (cmd === 'e') return say('已重新讀取')
      if (dirty > 0)
        change(
          all
            .filter(isNotificationChanged)
            .map((l) => ({ ...l, status: l.base.status })),
        )
      say('已放棄所有未儲存的變更（u 可以復原）')
    } else if (cmd === 'delete') dismiss(ids)
    else if (cmd === 'unlink') unlink(ids)
    else if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^\d+$/.test(cmd)) moveTo(Number(cmd) - 1)
    else if (cmd) say(`不認得的指令：${cmd}`, 'error')
  }

  function toFilter() {
    if (mode === 'visual') setMode('normal')
    filterInput.current?.focus()
    filterInput.current?.select()
  }

  function startCommand() {
    commandIds.current = targetIds()
    setCommand('')
    setMode('command')
  }

  // ---------- keys

  function runNormal(k: Key): boolean {
    if (saving) return false
    const p = pending.current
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
    if (p.op) {
      const op = p.op + k
      if (op === 'dd')
        return done(() => dismiss(idsIn({ from: row, to: row + count - 1 })))
      if (op === 'gg') return done(() => moveTo(p.count ? count - 1 : 0))
      if (op === 'gx') return done(() => openTransaction())
      const dir = p.op === '<C-w>' ? windowDirection(k) : null
      if (dir) return done(() => movePane(dir, gridRef.current))
      pending.current = { count: '', op: '' }
      return true
    }
    switch (k) {
      case 'j':
      case '<Down>':
        return done(() => moveTo(row + count))
      case 'k':
      case '<Up>':
        return done(() => moveTo(row - count))
      case 'G':
        return done(() => moveTo(p.count ? count - 1 : lines.length - 1))
      case '<C-d>':
        return done(() => moveTo(row + scroll.half()))
      case '<C-u>':
        return done(() => moveTo(row - scroll.half()))
      case '<C-f>':
      case '<PageDown>':
        return done(() => moveTo(row + scroll.page()))
      case '<C-b>':
      case '<PageUp>':
        return done(() => moveTo(row - scroll.page()))
      case '<C-e>':
      case '<C-y>':
        return done(() => {
          const to = scroll.scrollLines(k === '<C-e>' ? count : -count)
          if (to !== null) moveTo(to)
        })
      case 'g':
      case '<C-w>':
        pending.current = { count: p.count, op: k }
        return true
      case ':':
        return done(startCommand)
      case '/':
        return done(toFilter)
      case '?':
        return done(() => setHelp(true))
      case 'K':
        return done(() => setPeek(current?.id ?? null))
      case '<C-s>':
      case '<D-s>':
        return done(() => {
          setMode('normal')
          void save()
        })
    }
    if (mode === 'visual') {
      const end = (fn: (ids: Array<string>) => void) =>
        done(() => {
          if (selection) fn(idsIn(selection))
          moveTo(selection?.from ?? row)
          setMode('normal')
        })
      switch (k) {
        case '<Esc>':
        case '<C-c>':
        case 'v':
        case 'V':
          return done(() => setMode('normal'))
        case 'o':
          return done(() => {
            setCursor(placeAt(from))
            setAnchor(placeAt(row))
          })
        case 'd':
        case 'D':
        case 'x':
          return end(dismiss)
        default:
          pending.current = { count: '', op: '' }
          return false
      }
    }
    switch (k) {
      case 'v':
      case 'V':
        return done(() => {
          if (!current) return
          setCursor(placeAt(row))
          setAnchor(placeAt(row))
          setMode('visual')
        })
      case 'd':
        pending.current = { count: p.count, op: k }
        return true
      case 'x':
        return done(() => dismiss(idsIn({ from: row, to: row + count - 1 })))
      case '<CR>':
        return done(() => openTransaction())
      case 'u':
        return done(() => step(true))
      case '<C-r>':
        return done(() => step(false))
      case '<Esc>':
        return done(() => setMessage(null))
      default:
        pending.current = { count: '', op: '' }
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

  // ---------- standard mode (ADR-155)

  function tickRange(to: number) {
    const start = rowOf(tickFrom.current)
    const end = clamp(to)
    setTicked(
      new Set(idsIn({ from: Math.min(start, end), to: Math.max(start, end) })),
    )
  }

  function toggleTick(index: number) {
    const line = lines.at(index)
    if (!line) return
    const next = new Set(ticked)
    if (next.has(line.id)) next.delete(line.id)
    else next.add(line.id)
    setTicked(next)
    tickFrom.current = placeAt(index)
  }

  function pickLine(index: number, e: React.MouseEvent) {
    const at = placeAt(index)
    if (standard) {
      setCursor(at)
      if (e.shiftKey) return tickRange(index)
      if (e.ctrlKey || e.metaKey) return toggleTick(index)
      tickFrom.current = at
    } else if (e.shiftKey) {
      if (mode !== 'visual') setAnchor(placeAt(row))
      setMode('visual')
      setCursor(at)
      return
    } else {
      setMode('normal')
      setCursor(at)
    }
    gridRef.current?.focus({ preventScroll: true })
    if (e.detail === 2 && notificationLink(lines[index].base))
      openTransaction(lines[index])
  }

  function standardKey(e: React.KeyboardEvent): boolean {
    const goTo = (to: number) => {
      if (e.shiftKey) tickRange(to)
      else tickFrom.current = placeAt(to)
      moveTo(to)
    }
    if (e.ctrlKey || e.metaKey) {
      switch (e.key.toLowerCase()) {
        case 'z':
          step(!e.shiftKey)
          return true
        case 'y':
          step(false)
          return true
        case 'a':
          setTicked(new Set(lines.map((l) => l.id)))
          return true
        case 'f':
          toFilter()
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
        goTo(row + 1)
        return true
      case 'ArrowUp':
        goTo(row - 1)
        return true
      case 'PageDown':
        goTo(row + scroll.page())
        return true
      case 'PageUp':
        goTo(row - scroll.page())
        return true
      case 'Home':
        goTo(0)
        return true
      case 'End':
        goTo(lines.length - 1)
        return true
      case 'Enter':
        openTransaction()
        return true
      case ' ':
        toggleTick(row)
        return true
      case 'Delete':
      case 'Backspace':
        dismiss(targetIds())
        return true
      case 'Escape':
        setTicked(new Set())
        setMessage(null)
        return true
      case ':':
        startCommand()
        return true
    }
    return false
  }

  function onContextLine(e: React.MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')
    if (!el) return
    const index = Number(el.dataset.line)
    if (standard) {
      if (!ticked.has(lines[index].id)) setTicked(new Set())
    } else if (mode === 'visual') {
      if (selection && index >= selection.from && index <= selection.to) return
      setMode('normal')
    }
    setCursor(placeAt(index))
  }

  function lineMenu() {
    const ids = new Set(targetIds())
    const chosen = all.filter((l) => ids.has(l.id))
    const one = chosen.length === 1 ? chosen[0] : null
    const back =
      chosen.some((l) => l.status === 'dismissed') &&
      !chosen.some((l) => l.status === 'waiting')
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') setMode('normal')
      void run()
    }
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    const several = chosen.length > 1 ? ` ${chosen.length} 則` : ''
    return (
      <ContextMenuContent
        className="w-56"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (mode !== 'command')
            gridRef.current?.focus({ preventScroll: true })
        }}
      >
        <ContextMenuItem
          disabled={typeof toggleDismissed(chosen) === 'string'}
          onSelect={act(() => dismiss([...ids]))}
        >
          {back ? '恢復待記帳' : '刪除'}
          {several}
          {keys('dd', 'Delete')}
        </ContextMenuItem>
        {chosen.some((l) => l.status === 'recorded') && (
          <ContextMenuItem
            onSelect={act(() =>
              unlink(
                chosen.filter((l) => l.status === 'recorded').map((l) => l.id),
              ),
            )}
          >
            取消記帳（交易留著）{keys(':unlink')}
          </ContextMenuItem>
        )}
        {one && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              disabled={!notificationLink(one.base)}
              onSelect={act(() => openTransaction(one))}
            >
              開啟交易{keys('gx', 'Enter')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    )
  }

  const feed = useKeyFeed(keymap, 'notifications', (k) => {
    // K's popover stays until the next key.
    if (peek !== null) setPeek(null)
    return mode === 'command' ? runCommandKey(k) : runNormal(k)
  })

  // ---------- render

  const problem = current ? problems.get(current.id) : undefined
  const status =
    message ?? (problem ? { text: problem, tone: 'error' as const } : null)

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          onUndo={() => step(true)}
          onRedo={() => step(false)}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="則"
          actions={[
            {
              label: lines.every((l) => l.status === 'dismissed')
                ? '恢復待記帳'
                : '刪除',
              run: () => dismiss(targetIds()),
              destructive: lines.some((l) => l.status !== 'dismissed'),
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
        aria-label="手機通知"
        aria-rowcount={lines.length}
        data-pane="notifications"
        data-editor
        onKeyDown={
          mode === 'command'
            ? undefined
            : standard
              ? (e) => {
                  if (standardKey(e)) e.preventDefault()
                }
              : mode === 'visual'
                ? feed.onVisualKeyDown
                : feed.onNormalKeyDown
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
                  <span />
                  {notificationColumns.map((c) => (
                    <span
                      key={c}
                      role="columnheader"
                      className="flex items-center px-2"
                    >
                      {notificationLabels[c]}
                    </span>
                  ))}
                </div>

                {lines.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    {items.length > 0 ? (
                      filtered ? (
                        '沒有符合篩選的通知。'
                      ) : (
                        '都刪除了，沒有要記帳的通知。'
                      )
                    ) : (
                      <>
                        還沒有收到通知。先到{' '}
                        <Link
                          to="/settings/phone-notifications"
                          className="text-foreground underline underline-offset-4"
                        >
                          設定
                        </Link>{' '}
                        讓手機把通知傳進來。
                      </>
                    )}
                  </p>
                )}

                <div
                  style={{ height: virtualizer.getTotalSize() }}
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
                        style={{ top: row * ROW_HEIGHT, height: ROW_HEIGHT }}
                      />
                      <div
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 z-10 border-2 border-kraft/40 group-focus:border-kraft"
                        style={{ top: row * ROW_HEIGHT, height: ROW_HEIGHT }}
                      />
                    </>
                  )}
                  {/* A pause before each, so that crossing the list with
                      the mouse opens none. */}
                  <TooltipProvider delayDuration={400} skipDelayDuration={0}>
                    {virtualizer.getVirtualItems().map((item) => (
                      <LineView
                        key={lines[item.index].id}
                        line={lines[item.index]}
                        index={item.index}
                        budgets={budgets}
                        template={layout.template}
                        problem={problems.get(lines[item.index].id)}
                        ticked={
                          standard ? ticked.has(lines[item.index].id) : null
                        }
                        onPick={(e) => pickLine(item.index, e)}
                        onTick={(e) => {
                          if (e.shiftKey) tickRange(item.index)
                          else toggleTick(item.index)
                        }}
                        peek={peek === lines[item.index].id}
                      />
                    ))}
                  </TooltipProvider>
                </div>
              </div>
            </div>
          </ContextMenuTrigger>
          {lineMenu()}
        </ContextMenu>
      </div>

      <KeyHelp
        standard={standard}
        extra={notificationStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={notificationKeys}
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
        ) : status ? (
          <span
            role={status.tone === 'error' ? 'alert' : 'status'}
            className={cn(
              'truncate',
              status.tone === 'error'
                ? 'text-destructive'
                : 'text-muted-foreground',
            )}
          >
            {status.text}
          </span>
        ) : (
          <Hints
            text={
              standard
                ? 'Delete 刪除 · Enter 開啟交易 · 右鍵更多動作 · 改完自動儲存'
                : 'jk 移動 · K 看全文 · dd 刪除 · gx 開啟交易 · V 選取 · / 篩選 · :w 儲存 · ? 快捷鍵'
            }
          />
        )}
      </div>
    </div>
  )
}

const tone: Record<NotificationLine['status'], string> = {
  waiting: 'text-kraft-ink',
  recorded: '',
  dismissed: 'text-muted-foreground',
}

function LineView({
  line,
  index,
  budgets,
  template,
  problem,
  ticked,
  onPick,
  onTick,
  peek,
}: {
  line: NotificationLine
  index: number
  budgets: BudgetsById
  template: string
  problem: string | undefined
  /** null outside standard mode. */
  ticked: boolean | null
  onPick: (e: React.MouseEvent) => void
  onTick: (e: React.MouseEvent) => void
  /** Whether K shows it in full. */
  peek: boolean
}) {
  const link = line.status === 'recorded' ? notificationLink(line.base) : null
  const text = (c: NotificationColumn) => notificationCellText(line, c, budgets)
  // Struck out until it is saved, as in every grid; then it is gone.
  const deleting = line.status === 'dismissed' && isNotificationChanged(line)
  const cell = 'flex min-w-0 items-center px-2 whitespace-nowrap'
  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      data-line={index}
      className={cn(
        'absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
        ticked && 'bg-kraft/15',
        line.status === 'dismissed' && 'text-muted-foreground',
        deleting && 'line-through',
      )}
      style={{
        top: index * ROW_HEIGHT,
        height: ROW_HEIGHT,
        gridTemplateColumns: template,
      }}
      onMouseDown={(e) => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('a')) return
        e.preventDefault()
        onPick(e)
      }}
    >
      <span
        onMouseDown={
          ticked === null
            ? undefined
            : (e) => {
                e.preventDefault()
                e.stopPropagation()
                if (e.button === 0) onTick(e)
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
        {problem
          ? '!'
          : deleting
            ? '-'
            : isNotificationChanged(line)
              ? '~'
              : ''}
      </span>
      <span className={cn(cell, 'font-mono text-xs text-muted-foreground')}>
        {text('received')}
      </span>
      <span className={cell}>
        <span className="truncate">{text('app')}</span>
      </span>
      <InFull line={line} budgets={budgets} peek={peek}>
        <span className={cell}>
          <span className="truncate">{text('title')}</span>
        </span>
        <span className={cn(cell, 'gap-2')}>
          <span className="truncate">{text('text')}</span>
          {line.base.times > 1 && (
            <span
              className="shrink-0 font-mono text-xs text-muted-foreground"
              title={`兩分鐘內收到 ${line.base.times} 次`}
            >
              ×{line.base.times}
            </span>
          )}
        </span>
      </InFull>
      <span
        className={cn(cell, 'gap-1', tone[line.status])}
        title={recordHint(line, budgets)}
      >
        <span className="truncate">{text('record')}</span>
        {link && (
          <Link
            to="/b/$budgetId/accounts/$accountId"
            params={{ budgetId: link.budgetId, accountId: link.accountId }}
            search={{ q: link.q }}
            aria-label="開啟交易"
            title="開啟交易"
            // Above the cursor's frame.
            className="relative z-20 ml-auto shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ArrowUpRightIcon className="size-3.5" />
          </Link>
        )}
      </span>
    </div>
  )
}

/**
 * A line's 標題 and 內容 cells, with the notification as the phone showed it,
 * line breaks and all, in a popover: opened with K, or by hovering them
 * when they are cut off (as the register's 發票 cell, ADR-231).
 */
function InFull({
  line,
  budgets,
  peek,
  children,
}: {
  line: NotificationLine
  budgets: BudgetsById
  peek: boolean
  children: React.ReactNode
}) {
  const [hovered, setHovered] = useState(false)
  const cells = useRef<HTMLDivElement>(null)
  const n = line.base
  const cutOff = () =>
    [...(cells.current?.querySelectorAll('.truncate') ?? [])].some(
      (e) => e.scrollWidth > e.clientWidth,
    )
  return (
    <Tooltip
      open={peek || hovered}
      onOpenChange={(open) => setHovered(open && cutOff())}
    >
      <TooltipTrigger asChild>
        <div ref={cells} className="col-span-2 grid grid-cols-subgrid">
          {children}
        </div>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="max-w-xl p-0 text-sm"
      >
        <div className="max-h-[calc(var(--radix-tooltip-content-available-height)-1rem)] overflow-y-auto px-3 py-2 leading-relaxed">
          <p className="font-medium break-words">{n.title || n.app}</p>
          <p className="text-xs text-muted-foreground">
            {[
              n.title && n.app,
              receivedText(n.receivedAt),
              n.times > 1 && `收到 ${n.times} 次`,
              recordHint(line, budgets),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {n.text && (
            <p className="mt-1.5 break-words whitespace-pre-wrap">{n.text}</p>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
