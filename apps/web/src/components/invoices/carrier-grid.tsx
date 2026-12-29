import { ReceiptTextIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CommandLine } from '#/components/command-line'
import { Hints } from '#/components/hints'
import { StandardBar } from '#/components/standard-bar'
import { Checkbox } from '#/components/ui/checkbox'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '#/components/ui/context-menu'
import { api } from '#/lib/api'
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import {
  carrierBatch,
  carrierCellText,
  carrierColumns,
  carrierHint,
  carrierLabels,
  carrierLines,
  clearCarrierAccount,
  isCarrierChanged,
  mergeSavedCarriers,
  patchCarrierAccount,
} from '#/lib/carriers'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { accountChoices, invoiceProblemMessages } from '#/lib/invoices'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import { rankCell } from '#/lib/register'
import { plainWords } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, carrierKeys, carrierStandard } from '../register/key-help'
import {
  EXTEND,
  clickOf,
  pressedBeside,
  useLineDrag,
} from '../register/use-grid-mouse'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import type { CarrierColumn, CarrierLine } from '#/lib/carriers'
import type { InvoiceCarrier, InvoicePage } from '#/lib/invoices'
import type { Key, Keymap } from '#/lib/keymap'
import type { Context } from '#/lib/register'
import type { Suggestion } from '../register/cell-editor'
import type { Click } from '../register/use-grid-mouse'

// The 發票 page's 載具 view (ADR-216): every carrier of the caller, with
// the account it pays from in this budget, saved through the invoices
// batch with :w (standard mode saves as it goes, ADR-155). A carrier is
// known by its id: renamed in 發票存摺, it keeps its account.

const ROW_HEIGHT = 32
const GUTTER = 28
const STANDARD_GUTTER = 52
const widths: Record<CarrierColumn, number> = {
  kind: 120,
  name: 180,
  account: 180,
  invoices: 72,
  last: 100,
}
const accountCol = carrierColumns.indexOf('account')
const template = (gutter: number) =>
  `${gutter}px ${carrierColumns.map((c) => `${widths[c]}px`).join(' ')}`
const lefts = (gutter: number) => {
  const out = {} as Record<CarrierColumn, number>
  let x = gutter
  for (const c of carrierColumns) {
    out[c] = x
    x += widths[c]
  }
  return out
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

/** The `:` commands of the view, from its `?` reference. */
const COMMANDS = commandsOf(carrierKeys)

export function CarrierGrid({
  budgetId,
  carriers,
  matchable,
  ctx,
  keymap,
  readOnly,
  reload,
  onInvoices,
  onQuit,
}: {
  budgetId: string
  carriers: Array<InvoiceCarrier>
  /** Whether the budget records invoices (a TWD budget). */
  matchable: boolean
  ctx: Context
  keymap: Keymap
  readOnly: boolean
  /** Fetches the page again (its carriers). */
  reload: () => Promise<InvoicePage>
  /** Back to the invoices. */
  onInvoices: () => void
  onQuit: () => void
}) {
  const standard = useStandardMode()
  const gutter = standard ? STANDARD_GUTTER : GUTTER
  const at = lefts(gutter)
  const [lines, setLines] = useState(() => carrierLines(carriers))
  const [cursor, setCursor] = useState({ row: 0, col: accountCol })
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(null)
  const [problems, setProblems] = useState<Map<string, string>>(new Map())
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [help, setHelp] = useState(false)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [savedAt, setSavedAt] = useState<number | null>(null)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLElement>(null)
  const history = useRef<{
    undo: Array<Array<CarrierLine>>
    redo: Array<Array<CarrierLine>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const commandIds = useRef<Array<string> | null>(null)
  const tickFrom = useRef(0)
  const tried = useRef('')
  const latest = useRef(lines)

  const dirty = lines.filter(isCarrierChanged).length
  const current = lines.at(cursor.row)
  const column = carrierColumns[cursor.col]
  const selection: Range | null =
    mode === 'visual'
      ? {
          from: clamp(Math.min(anchor, cursor.row)),
          to: clamp(Math.max(anchor, cursor.row)),
        }
      : null

  const scroll = useGridScroll(scrollRef, { line: cursor.row })
  useEffect(() => {
    setEditorStatus({ mode, dirty, standard })
  }, [mode, dirty, standard])
  useEffect(() => () => setEditorStatus(null), [])
  useEffect(() => {
    if (mode === 'normal' && !help)
      gridRef.current?.focus({ preventScroll: true })
  }, [mode, help])
  useEffect(() => {
    latest.current = lines
  }, [lines])

  // Standard mode saves as it goes (ADR-155): the line being typed in and
  // lines with problems wait; the same changes are not tried twice.
  useEffect(() => {
    if (!standard || readOnly || saving || mode === 'command') return
    const except = mode === 'insert' ? (current?.id ?? null) : null
    const waiting = lines.filter((l) => isCarrierChanged(l) && l.id !== except)
    if (waiting.length === 0) return
    const signature = JSON.stringify(waiting)
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // ---------- buffer changes

  function change(next: Array<CarrierLine>) {
    history.current.undo.push(lines)
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    setLines(next)
  }

  /** A step laid over what is saved now, so standard mode's undo sends the opposite. */
  function restore(step: Array<CarrierLine>): Array<CarrierLine> {
    const byId = new Map(step.map((l) => [l.id, l]))
    return lines.map((l) => {
      const s = byId.get(l.id)
      return s ? { ...s, base: l.base } : l
    })
  }

  function undo() {
    const prev = history.current.undo.pop()
    if (!prev) return say('已經是最早的狀態')
    history.current.redo.push(lines)
    setLines(restore(prev))
    say('已復原')
  }

  function redo() {
    const next = history.current.redo.pop()
    if (!next) return say('已經是最新的狀態')
    history.current.undo.push(lines)
    setLines(restore(next))
    say('已重做')
  }

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text: standard ? plainWords(text) : text, tone })
  }

  function clamp(row: number) {
    return Math.max(0, Math.min(row, lines.length - 1))
  }

  function moveTo(row: number, col: number) {
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, carrierColumns.length - 1)),
    })
  }

  function idsIn({ from, to }: Range): Array<string> {
    return lines.slice(from, to + 1).map((l) => l.id)
  }

  /** The ticked lines (standard mode), else the selection, else the cursor's line. */
  function targetIds(): Array<string> {
    if (standard && ticked.size > 0)
      return lines.filter((l) => ticked.has(l.id)).map((l) => l.id)
    if (selection) return idsIn(selection)
    return current ? [current.id] : []
  }

  /** Why the carriers cannot be changed here, or null. */
  function locked(): string | null {
    if (readOnly) return '你只能檢視這個帳本，不能設定載具'
    if (!matchable) return '只有新台幣的帳本能記發票'
    return null
  }

  // ---------- operations on lines by id (ADR-154)

  /** `dd`: the carriers pay from no account. */
  function clearLines(ids: Array<string>) {
    const why = locked()
    if (why) return say(why, 'error')
    const set = new Set(ids)
    let reason = ''
    let n = 0
    const next = lines.map((l) => {
      if (!set.has(l.id)) return l
      const cleared = clearCarrierAccount(l)
      if (typeof cleared === 'string') {
        reason ||= cleared
        return l
      }
      n++
      return cleared
    })
    setTicked(new Set())
    if (n === 0) return say(reason || '沒有改變', reason ? 'error' : 'info')
    change(next)
    say(`${n} 個載具不是付款方式（:w 儲存）`)
  }

  /** `:invoices`: back to the invoices, once nothing waits to be saved. */
  function goInvoices() {
    if (dirty > 0 && !standard)
      return say(`還有 ${dirty} 個未儲存（:w 儲存，:e! 放棄）`, 'error')
    onInvoices()
  }

  // ---------- cells

  function startInsertAt(index: number, colIndex: number, clear = false) {
    const line = lines.at(index)
    const col = carrierColumns[colIndex]
    if (!line) return say('還沒有載具：取得發票後會列出來')
    setCursor({ row: index, col: colIndex })
    if (col !== 'account') {
      const c = line.base
      return say(
        col === 'invoices' || col === 'last'
          ? `${c.invoices} 張發票${c.lastDate ? `，最近一張在 ${c.lastDate}` : ''}`
          : `${carrierCellText(line, 'kind', ctx)}${c.name ? `「${c.name}」` : ''}：名稱在發票存摺改，這裡跟著它`,
      )
    }
    const why = locked()
    if (why) return say(why, 'error')
    setEdit(clear ? '' : carrierCellText(line, col, ctx))
    setPick(0)
    setNavigated(false)
    setMode('insert')
  }

  const own =
    mode === 'insert' && current ? carrierCellText(current, column, ctx) : ''

  function suggestions(): Array<Suggestion> {
    if (mode !== 'insert' || !current || column !== 'account') return []
    return rankCell(accountChoices(ctx), edit, own, (o) => o.label)
  }

  function takenIndex(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    if (navigated) return Math.min(pick, options.length - 1)
    if (edit === '' || edit === own) return -1
    const exact = options.findIndex((o) => o.label === edit)
    return exact >= 0 ? exact : 0
  }

  /** What Enter keeps: the account moved to or typed; nothing typed is none. */
  function chosenText(): string {
    const options = suggestions()
    const i = takenIndex(options)
    return i >= 0 ? options[i].label : edit
  }

  function commitCell(value: string, picked = navigated): boolean {
    if (!current) return false
    if (!picked && edit === own) return true
    const next = patchCarrierAccount(current, value, ctx)
    if (typeof next === 'string') {
      say(next, 'error')
      return false
    }
    if (next.accountId !== current.accountId) {
      change(lines.map((l) => (l.id === next.id ? next : l)))
      const rest = new Map(problems)
      if (rest.delete(next.id)) setProblems(rest)
    }
    setMessage(null)
    return true
  }

  // ---------- saving

  async function save(except: string | null = null): Promise<boolean> {
    const why = locked()
    if (why) {
      say(why, 'error')
      return false
    }
    const sending = lines.filter(
      (l) => l.id !== except && !problems.has(l.id) && isCarrierChanged(l),
    )
    if (sending.length === 0) {
      if (!standard) say('沒有需要儲存的變更')
      return true
    }
    const sent = new Map(sending.map((l) => [l.id, l.accountId]))
    setSaving(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/invoices/batch',
        { params: { path: { budgetId } }, body: carrierBatch(sending) },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const found = new Map<string, string>()
        for (const p of error.errors)
          found.set(
            p.id,
            invoiceProblemMessages[p.code] ?? errorCodeMessage(p.code),
          )
        setProblems(found)
        say(
          `${found.size} 個有問題，沒有儲存：${[...found.values()][0]}`,
          'error',
        )
        return false
      }
      if (!data) {
        say(apiErrorMessage(error), 'error')
        return false
      }
      const fresh = await reload()
      const left = latest.current.filter(
        (l) => isCarrierChanged(l) && sent.get(l.id) !== l.accountId,
      )
      setLines(mergeSavedCarriers(fresh.carriers, left))
      setProblems(new Map())
      if (!standard) history.current = { undo: [], redo: [] }
      if (standard) setSavedAt(Date.now())
      else say(`已儲存：載具 ${sending.length} 個`)
      return true
    } catch {
      say('無法連線至伺服器', 'error')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function discard() {
    const fresh = await reload()
    change(carrierLines(fresh.carriers))
    setProblems(new Map())
    say('已放棄所有未儲存的變更（u 可以復原）')
  }

  async function runCommand(raw: string) {
    const cmd = raw.trim()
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
    else if (cmd === 'invoices') goInvoices()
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
    if (p.op) {
      const op = p.op + k
      if (op === 'dd')
        return done(() =>
          clearLines(idsIn({ from: cursor.row, to: cursor.row + count - 1 })),
        )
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
        return done(() => moveTo(cursor.row, carrierColumns.length - 1))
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
      switch (k) {
        case '<Esc>':
        case '<C-c>':
        case 'v':
        case 'V':
          return done(() => setMode('normal'))
        case 'd':
        case 'D':
          return done(() => {
            if (selection) clearLines(idsIn(selection))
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
      case '<CR>':
      case '<Tab>':
      case '<S-Tab>':
        if (commitCell(chosenText())) setMode('normal')
        return true
      case '<Esc>':
        if (!navigated && edit === own) setMode('normal')
        else if (commitCell(chosenText())) setMode('normal')
        return true
      case '<C-c>':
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

  function leaveCell(): boolean {
    if (mode !== 'insert') return true
    if (!commitCell(chosenText())) return false
    setMode('normal')
    return true
  }

  function pickCell(index: number, col: number, click: Click) {
    if (!leaveCell()) return
    if (standard) {
      setCursor({ row: index, col })
      if (click.extend) return tickRange(tickFrom.current, index)
      if (click.toggle) return toggleTick(index)
      tickFrom.current = index
      return startInsertAt(index, col)
    }
    if (click.extend) {
      if (mode !== 'visual') setAnchor(cursor.row)
      setMode('visual')
      setCursor({ row: index, col })
      return
    }
    setMode('normal')
    setCursor({ row: index, col })
    if (click.enter) startInsertAt(index, col)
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
        moveTo(cursor.row, cursor.col + 1)
        return true
      case 'ArrowLeft':
        moveTo(cursor.row, cursor.col - 1)
        return true
      case 'Tab':
        moveTo(cursor.row, cursor.col + (e.shiftKey ? -1 : 1))
        return true
      case 'Enter':
      case 'F2':
        startInsertAt(cursor.row, cursor.col)
        return true
      case ' ':
        toggleTick(cursor.row)
        return true
      case 'Delete':
      case 'Backspace':
        clearLines(targetIds())
        return true
      case 'Escape':
        setTicked(new Set())
        setMessage(null)
        return true
      case ':':
        setCommand('')
        setMode('command')
        return true
    }
    if ([...e.key].length === 1 && column === 'account') {
      startInsertAt(cursor.row, cursor.col, true)
      setEdit(e.key)
      return true
    }
    return false
  }

  function standardEditKey(e: React.KeyboardEvent): boolean {
    const options = suggestions()
    const ctrl = e.ctrlKey || e.metaKey
    if (ctrl && e.key.toLowerCase() === 's') {
      if (commitCell(chosenText())) {
        setMode('normal')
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
        if (options.length > 0) return runInsert(down ? '<Down>' : '<Up>')
        if (commitCell(chosenText())) {
          setMode('normal')
          moveTo(cursor.row + (down ? 1 : -1), cursor.col)
        }
        return true
      }
      case 'Tab':
      case 'Enter':
        return runInsert('<CR>')
      case 'Escape':
        return runInsert('<C-c>')
    }
    return false
  }

  function onContextLine(e: React.MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-row-id]')
    const index = el ? lines.findIndex((l) => l.id === el.dataset.rowId) : -1
    if (index < 0 || !leaveCell()) return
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
    const one = ids.length === 1 ? lines.find((l) => l.id === ids[0]) : null
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') setMode('normal')
      void run()
    }
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    return (
      <ContextMenuContent
        className="w-56"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (mode !== 'insert' && mode !== 'command')
            gridRef.current?.focus({ preventScroll: true })
        }}
      >
        {one && (
          <ContextMenuItem
            disabled={locked() !== null}
            onSelect={act(() => {
              startInsertAt(lines.indexOf(one), accountCol)
            })}
          >
            設定付款帳戶…{keys('Enter')}
          </ContextMenuItem>
        )}
        <ContextMenuItem
          variant="destructive"
          disabled={locked() !== null || ids.length === 0}
          onSelect={act(() => clearLines(ids))}
        >
          不是付款方式{ids.length > 1 ? ` ${ids.length} 個` : ''}
          {keys('dd', 'Delete')}
        </ContextMenuItem>
      </ContextMenuContent>
    )
  }

  useLineDrag(
    scrollRef,
    !standard && (mode === 'normal' || mode === 'visual')
      ? (line) => pickCell(line, cursor.col, EXTEND)
      : null,
  )

  const feed = useKeyFeed(keymap, 'carriers', (k) => {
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
        (problem ? { text: problem, tone: 'error' as const } : null))
  const width = carrierColumns.reduce((sum, c) => sum + widths[c], gutter)
  const button =
    'inline-flex h-7 items-center gap-1 rounded-md px-2 hover:bg-accent disabled:pointer-events-none disabled:opacity-40'
  const keep = (e: React.MouseEvent) => e.preventDefault()

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 items-center gap-1 text-sm">
        <button
          type="button"
          className={cn(button, 'text-muted-foreground')}
          title={standard ? '回到發票' : '回到發票 :invoices'}
          onMouseDown={keep}
          onClick={goInvoices}
        >
          <ReceiptTextIcon className="size-3.5" />
          發票
        </button>
        <span className="font-medium">載具</span>
      </div>
      {standard && (
        <StandardBar
          onHelp={() => setHelp(true)}
          onUndo={undo}
          onRedo={redo}
          canUndo={history.current.undo.length > 0}
          canRedo={history.current.redo.length > 0}
          ticked={ticked.size}
          unit="個"
          actions={
            locked()
              ? []
              : [
                  {
                    label: '不是付款方式',
                    run: () => clearLines(targetIds()),
                    destructive: true,
                  },
                ]
          }
          onUntick={() => setTicked(new Set())}
          savedAt={savedAt}
        />
      )}
      <div
        ref={gridRef}
        tabIndex={0}
        role="grid"
        aria-label="載具"
        aria-rowcount={lines.length}
        data-pane="carriers"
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
                // A click beside the lines keeps what is typed.
                if (!pressedBeside(e)) return
                if (mode === 'visual') setMode('normal')
                if (mode !== 'insert') return
                e.preventDefault()
                if (leaveCell()) gridRef.current?.focus({ preventScroll: true })
              }}
            >
              <div style={{ width }} className="relative">
                <div
                  role="row"
                  data-head
                  className="sticky top-0 z-20 grid border-b border-rule bg-card text-xs text-muted-foreground"
                  style={{
                    gridTemplateColumns: template(gutter),
                    height: ROW_HEIGHT,
                  }}
                >
                  <span />
                  {carrierColumns.map((c) => (
                    <span
                      key={c}
                      role="columnheader"
                      className={cn(
                        'flex items-center px-2',
                        c === 'invoices' && 'justify-end',
                      )}
                    >
                      {carrierLabels[c]}
                    </span>
                  ))}
                </div>

                {lines.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    還沒有載具：取得發票後，發票上的載具會列在這裡。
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
                            left: at[column],
                            width: widths[column],
                            height: ROW_HEIGHT,
                          }}
                        />
                      )}
                    </>
                  )}

                  {lines.map((l, index) => {
                    const changed = isCarrierChanged(l)
                    const bad = problems.get(l.id)
                    const isTicked = standard ? ticked.has(l.id) : null
                    return (
                      <div
                        key={l.id}
                        role="row"
                        aria-rowindex={index + 1}
                        data-row-id={l.id}
                        data-line={index}
                        className={cn(
                          'absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
                          isTicked && 'bg-kraft/15',
                        )}
                        style={{
                          top: index * ROW_HEIGHT,
                          height: ROW_HEIGHT,
                          gridTemplateColumns: template(gutter),
                        }}
                        onMouseDown={(e) => {
                          const target = (
                            e.target as HTMLElement
                          ).closest<HTMLElement>('[data-col]')
                          if (!target) return
                          e.preventDefault()
                          if (e.button !== 0) return
                          pickCell(
                            index,
                            Number(target.dataset.col),
                            clickOf(e),
                          )
                        }}
                      >
                        <span
                          onMouseDown={
                            isTicked === null
                              ? undefined
                              : (e) => {
                                  e.preventDefault()
                                  e.stopPropagation()
                                  if (e.button !== 0 || !leaveCell()) return
                                  if (e.shiftKey)
                                    tickRange(tickFrom.current, index)
                                  else toggleTick(index)
                                }
                          }
                          className={cn(
                            'flex items-center justify-center gap-1.5 font-mono text-xs',
                            bad ? 'text-destructive' : 'text-kraft-ink',
                            isTicked !== null && 'cursor-pointer',
                          )}
                          title={bad}
                        >
                          {isTicked !== null && (
                            <Checkbox
                              aria-label="勾選"
                              checked={isTicked}
                              onClick={(e) => e.preventDefault()}
                              onKeyDown={(e) => e.preventDefault()}
                              tabIndex={-1}
                            />
                          )}
                          {bad ? '!' : changed ? '~' : ''}
                        </span>
                        {carrierColumns.map((c, col) => (
                          <span
                            key={c}
                            data-col={col}
                            title={
                              c === 'account' ? carrierHint(l, ctx) : undefined
                            }
                            className={cn(
                              'flex items-center overflow-hidden px-2 whitespace-nowrap',
                              c === 'invoices' && 'amount justify-end',
                              (c === 'last' || c === 'kind') &&
                                'text-muted-foreground',
                              c === 'last' && 'font-mono text-xs',
                              c === 'account' && bad && 'text-destructive',
                            )}
                          >
                            <span className="truncate">
                              {carrierCellText(l, c, ctx)}
                            </span>
                          </span>
                        ))}
                      </div>
                    )
                  })}

                  {mode === 'insert' && current && (
                    <div
                      data-cell-editor
                      className="absolute z-30"
                      style={{
                        top: cursor.row * ROW_HEIGHT,
                        left: at[column],
                        width: widths[column],
                      }}
                    >
                      <CellEditor
                        inputRef={inputRef}
                        value={edit}
                        label={carrierLabels[column]}
                        width={widths[column]}
                        options={feed.waiting ? [] : options}
                        pick={takenIndex(options)}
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
                          if (commitCell(options[i].label, true))
                            setMode('normal')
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
        extra={carrierStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={carrierKeys}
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
              standard
                ? '點「付款帳戶」設定 · 右鍵更多動作 · 改完自動儲存'
                : 'Enter 設定付款帳戶 · dd 不是付款方式 · :invoices 回到發票 · :w 儲存 · ? 快捷鍵'
            }
          />
        )}
      </div>
    </div>
  )
}
