import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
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
import { apiErrorMessage, errorCodeMessage } from '#/lib/apiError'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { companyShort } from '#/lib/invoices'
import { movePane, windowDirection } from '#/lib/panes'
import {
  isPayeeChanged,
  keptOf,
  kindChoices,
  kindGuessed,
  mergeInto,
  mergeSavedPayees,
  mergeTarget,
  payeeBatch,
  payeeCellText,
  payeeColumns,
  payeeFacts,
  payeeHint,
  payeeLabels,
  payeeLines,
  payeeProblemMessages,
  payeeRows,
  payeeStatus,
  renamePayee,
  setKind,
  stays,
  toggleDeleted,
  toggleForgotten,
} from '#/lib/payees'
import { useStandardMode } from '#/lib/preferences'
import { rank, rankCell } from '#/lib/register'
import { plainWords } from '#/lib/standard'
import { cn } from '#/lib/utils'
import { CellEditor, eraseBeforeCaret, nextPick } from '../register/cell-editor'
import { KeyHelp, payeeKeys, payeeStandard } from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import type { Payee } from '#/lib/budget'
import type { Key, Keymap } from '#/lib/keymap'
import type { PayeeColumn, PayeeLine, PayeeRow } from '#/lib/payees'
import type { PayeeFacts } from '#/lib/query'
import type { Suggestion } from '../register/cell-editor'

// The 收付款對象 page's grid (ADR-225): a payee a line, renamed in 名稱,
// merged by naming another in 合併到, deleted with dd; the companies
// learned for it from invoices are lines under it (za), forgotten with dd.
// :w saves the buffer through the payees batch, all or nothing; standard
// mode saves as it goes (ADR-155). Lines mean what `src/lib/payees.ts` says.

const ROW_HEIGHT = 32
// Room for the marker (or the scheduled icon) and the arrow, with a little
// space around them (ADR-227).
const GUTTER = 36
const STANDARD_GUTTER = 60
const widths: Record<PayeeColumn, number> = {
  name: 160,
  kind: 64,
  sellers: 180,
  category: 240,
  merge: 160,
  count: 64,
}
const nameCol = payeeColumns.indexOf('name')
const mergeCol = payeeColumns.indexOf('merge')
/** The cells typed in, in their order. */
const typed: ReadonlySet<PayeeColumn> = new Set(['name', 'kind', 'merge'])
/** How the room past the columns' least widths is shared out. */
const stretch: Partial<Record<PayeeColumn, number>> = {
  name: 0.15,
  sellers: 0.15,
  category: 0.45,
  merge: 0.25,
}

interface Layout {
  lefts: Record<PayeeColumn, number>
  widths: Record<PayeeColumn, number>
  template: string
  width: number
}

/** Column positions for a grid `room` pixels wide (at least its minimum). */
function layoutOf(room: number, gutter: number): Layout {
  const least = payeeColumns.reduce((sum, c) => sum + widths[c], gutter)
  const extra = Math.max(0, room - least)
  const lefts = {} as Record<PayeeColumn, number>
  const sized = {} as Record<PayeeColumn, number>
  let x = gutter
  for (const c of payeeColumns) {
    sized[c] = widths[c] + Math.floor(extra * (stretch[c] ?? 0))
    lefts[c] = x
    x += sized[c]
  }
  return {
    lefts,
    widths: sized,
    template: `${gutter}px ${payeeColumns.map((c) => `${sized[c]}px`).join(' ')}`,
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

interface Problem {
  field: string
  message: string
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(payeeKeys)

// ---------- drafts (ADR-043)

const DRAFT_VERSION = 1

function draftKey(budgetId: string): string {
  return `factual:payees:${budgetId}`
}

function readDraft(key: string): Array<PayeeLine> | null {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { version?: number; lines?: unknown }
    return parsed.version === DRAFT_VERSION && Array.isArray(parsed.lines)
      ? (parsed.lines as Array<PayeeLine>)
      : null
  } catch {
    return null
  }
}

function writeDraft(key: string, lines: Array<PayeeLine> | null): void {
  try {
    if (!lines) localStorage.removeItem(key)
    else
      localStorage.setItem(
        key,
        JSON.stringify({
          version: DRAFT_VERSION,
          lines: lines.filter(isPayeeChanged),
        }),
      )
  } catch {
    // Drafts are a convenience (ADR-043).
  }
}

export function PayeeGrid({
  budgetId,
  payees,
  categories,
  keymap,
  readOnly,
  match,
  filterInput,
  reload,
  onOpenTransactions,
  onQuit,
}: {
  budgetId: string
  payees: Array<Payee>
  /** Category paths, for 上次分類. */
  categories: Map<string, { path: string }>
  keymap: Keymap
  /** A viewer: nothing can be changed. */
  readOnly: boolean
  /** The filter (`/`): which payees are shown; null for every one. */
  match: ((p: PayeeFacts) => boolean) | null
  /** The filter bar's field, which `/` goes to. */
  filterInput: React.RefObject<HTMLInputElement | null>
  /** Fetches the payees again. */
  reload: () => Promise<Array<Payee>>
  /** gx: the transactions of a payee, by its saved name. */
  onOpenTransactions: (name: string) => void
  onQuit: () => void
}) {
  const standard = useStandardMode()
  const [room, setRoom] = useState(0)
  const layout = layoutOf(room, standard ? STANDARD_GUTTER : GUTTER)
  const key = draftKey(budgetId)
  const [lines, setLines] = useState(() => {
    const draft = readDraft(key)
    return draft ? mergeSavedPayees(payees, draft) : payeeLines(payees)
  })
  const [open, setOpenIds] = useState<Set<string>>(new Set())
  const [cursor, setCursor] = useState({ row: 0, col: nameCol })
  const [mode, setMode] = useState<Mode>('normal')
  const [edit, setEdit] = useState('')
  const [bulk, setBulk] = useState(false)
  const [pick, setPick] = useState(0)
  const [navigated, setNavigated] = useState(false)
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(() =>
    readDraft(key)?.length
      ? { text: '已還原上次未儲存的變更', tone: 'info' }
      : null,
  )
  const [problems, setProblems] = useState<Map<string, Problem>>(new Map())
  const [saving, setSaving] = useState(false)
  const [anchor, setAnchor] = useState(0)
  const [help, setHelp] = useState(false)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [caretPoint, setCaretPoint] = useState<{
    x: number
    y: number
  } | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLElement>(null)
  const history = useRef<{
    undo: Array<Array<PayeeLine>>
    redo: Array<Array<PayeeLine>>
  }>({ undo: [], redo: [] })
  const pending = useRef({ count: '', op: '' })
  const commandRows = useRef<Array<PayeeRow> | null>(null)
  const bulkRows = useRef<Array<PayeeRow>>([])
  const tickFrom = useRef(0)
  const tried = useRef('')
  const latest = useRef(lines)

  // A line renamed in the buffer stays shown while its saved name matches.
  const keep = match
    ? (l: PayeeLine) =>
        match(payeeFacts(l)) || match({ ...payeeFacts(l), name: l.base.name })
    : undefined
  const rows = payeeRows(lines, open, keep)
  const dirty = lines.filter(isPayeeChanged).length
  const current = rows.at(cursor.row)
  const column = payeeColumns[cursor.col]
  const selection: Range | null =
    mode === 'visual' || (mode === 'insert' && bulk)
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
  useEffect(() => {
    latest.current = lines
    writeDraft(key, dirty > 0 ? lines : null)
  }, [lines, key, dirty])
  // A filter or a fold leaves the cursor on a line that is there.
  useEffect(() => {
    if (cursor.row > 0 && cursor.row >= rows.length)
      setCursor((c) => ({ ...c, row: Math.max(0, rows.length - 1) }))
  }, [cursor.row, rows.length])

  // Standard mode saves as it goes (ADR-155): the line being typed in and
  // lines with problems wait; the same changes are not tried twice.
  useEffect(() => {
    if (!standard || readOnly || saving || mode === 'command') return
    const except = mode === 'insert' ? (current?.line.id ?? null) : null
    const waiting = lines.filter((l) => isPayeeChanged(l) && l.id !== except)
    if (waiting.length === 0) return
    const signature = JSON.stringify(waiting)
    if (signature === tried.current) return
    tried.current = signature
    void save(except)
  })

  // ---------- buffer changes

  function change(next: Array<PayeeLine>) {
    history.current.undo.push(lines)
    if (history.current.undo.length > 200) history.current.undo.shift()
    history.current.redo = []
    setLines(next)
    // A line changed again is tried again.
    const fixed = new Map(problems)
    for (const l of next)
      if (lines.find((o) => o.id === l.id) !== l) fixed.delete(l.id)
    if (fixed.size !== problems.size) setProblems(fixed)
  }

  /** A step laid over what is saved now, so standard mode's undo sends the opposite. */
  function restore(step: Array<PayeeLine>): Array<PayeeLine> {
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
    return Math.max(0, Math.min(row, rows.length - 1))
  }

  function moveTo(row: number, col: number) {
    setCursor({
      row: clamp(row),
      col: Math.max(0, Math.min(col, payeeColumns.length - 1)),
    })
  }

  function rowsIn({ from, to }: Range): Array<PayeeRow> {
    return rows.slice(from, to + 1)
  }

  /** The ticked lines (standard mode), else the selection, else the cursor's line. */
  function targetRows(): Array<PayeeRow> {
    if (standard && ticked.size > 0)
      return rows.filter((r) => ticked.has(rowKey(r)))
    if (selection) return rowsIn(selection)
    return current ? [current] : []
  }

  /** The payees among rows (a company's line stands for nothing here). */
  function payeeIds(of: Array<PayeeRow>): Array<string> {
    return of.flatMap((r) => (r.kind === 'payee' ? [r.line.id] : []))
  }

  /** Why the payees cannot be changed, or null. */
  function locked(): string | null {
    return readOnly ? '你只能檢視這個帳本，不能修改收付款對象' : null
  }

  // ---------- operations on lines by id (ADR-154)

  /** `dd`: payees deleted (or back), companies forgotten (or back). */
  function removeRows(of: Array<PayeeRow>) {
    const why = locked()
    if (why) return say(why, 'error')
    setTicked(new Set())
    let next = lines
    let forgot = 0
    const companies = new Map<string, Array<string>>()
    for (const r of of)
      if (r.kind === 'seller')
        companies.set(r.line.id, [
          ...(companies.get(r.line.id) ?? []),
          r.seller.taxId,
        ])
    for (const [id, taxIds] of companies) {
      next = toggleForgotten(next, id, taxIds)
      forgot += taxIds.length
    }
    const ids = payeeIds(of)
    const del = toggleDeleted(next, ids)
    if (del.changed === 0 && forgot === 0)
      return say(del.reason || '沒有改變', del.reason ? 'error' : 'info')
    change(del.lines)
    const parts: Array<string> = []
    if (del.changed > 0) {
      const gone = ids.filter(
        (id) => del.lines.find((l) => l.id === id)?.deleted,
      ).length
      parts.push(
        gone === del.changed
          ? `${gone} 個標記刪除`
          : `${del.changed} 個刪除標記已變更`,
      )
    }
    if (forgot > 0) parts.push(`${forgot} 家公司的對應已變更`)
    say(
      `${parts.join('，')}${standard ? '' : '（:w 儲存）'}${del.reason ? `；${del.reason}` : ''}`,
      del.reason ? 'error' : 'info',
    )
  }

  /** `:merge [name]`: the payees merged into one, the most used or the one named. */
  function mergeRows(of: Array<PayeeRow>, name: string) {
    const why = locked()
    if (why) return say(why, 'error')
    const ids = payeeIds(of)
    let target: PayeeLine | null
    if (name) {
      const found = mergeTarget(lines, name)
      if (typeof found === 'string') return say(found, 'error')
      target = found
    } else {
      if (ids.length < 2)
        return say(
          '選兩個以上（V 或勾選）再 :merge，或 :merge 名稱 併入那個名稱',
          'error',
        )
      target = keptOf(lines, ids)
      if (!target) return say('選取的對象都不會留下來', 'error')
    }
    const next = mergeInto(lines, ids, target.id)
    if (typeof next === 'string') return say(next, 'error')
    setTicked(new Set())
    change(next)
    const n = ids.filter((id) => id !== target.id).length
    say(
      `${n} 個併入「${target.name}」${standard ? '' : '（:w 儲存，交易、排程和發票公司會一起移過去）'}`,
    )
  }

  /** `za`, `zo`, `zc`: the companies under the payees shown or hidden. */
  function setOpen(ids: Array<string>, how: 'toggle' | 'open' | 'close') {
    const withSellers = ids.filter((id) =>
      lines.some((l) => l.id === id && l.base.sellers.length > 0),
    )
    if (withSellers.length === 0)
      return say('沒有學到發票公司：在發票頁的品牌欄設定這個名稱後才會有')
    const next = new Set(open)
    const opening =
      how === 'open' ||
      (how === 'toggle' && withSellers.some((id) => !open.has(id)))
    for (const id of withSellers) {
      if (opening) next.add(id)
      else next.delete(id)
    }
    setOpenIds(next)
    // Folded, the cursor goes to the payee its company's line was under.
    if (!opening && current?.kind === 'seller' && !next.has(current.line.id)) {
      const parent = payeeRows(lines, next, keep).findIndex(
        (r) => r.kind === 'payee' && r.line.id === current.line.id,
      )
      if (parent >= 0) setCursor((c) => ({ ...c, row: parent }))
    }
  }

  /** gx: the payee's transactions, in every account's register. */
  function openTransactions(row: PayeeRow | undefined) {
    if (!row) return
    const base = row.line.base
    if (base.transactionCount === 0) return say(`「${base.name}」沒有交易`)
    if (dirty > 0 && !standard)
      return say(`還有 ${dirty} 個未儲存（:w 儲存，:e! 放棄）`, 'error')
    onOpenTransactions(base.name)
  }

  // ---------- cells

  function startInsertAt(index: number, colIndex: number, clear = false) {
    const row = rows.at(index)
    const col = payeeColumns[colIndex]
    if (!row)
      return say(
        '還沒有收付款對象：在帳戶明細記一筆交易時輸入名稱，就會出現在這裡',
      )
    setCursor({ row: index, col: colIndex })
    if (row.kind === 'seller')
      return say(
        `${row.seller.name}（統編 ${row.seller.taxId}）的發票會猜「${row.line.name}」；dd 讓它不再對應`,
      )
    if (!typed.has(col)) {
      const b = row.line.base
      return say(
        col === 'sellers'
          ? b.sellers.length > 0
            ? `發票公司是在發票頁的品牌欄學到的；za 展開，dd 讓一家不再對應`
            : '還沒有學到發票公司：在發票頁的品牌欄填這個名稱後，那家公司的發票就會猜它'
          : col === 'category'
            ? '上次分類是最近一筆有分類的交易的類別，記帳時會先填它'
            : `${b.transactionCount} 筆交易用這個名稱${b.transactionCount > 0 ? '（gx 看交易）' : ''}`,
      )
    }
    const why = locked()
    if (why) return say(why, 'error')
    if (row.line.deleted) return say('標記要刪除了：再 dd 取消', 'error')
    if (col !== 'merge' && row.line.mergeInto)
      return say(
        col === 'name'
          ? '要合併掉的對象不用改名：先清空「合併到」'
          : '要合併掉的對象不用標類型：先清空「合併到」',
        'error',
      )
    setEdit(clear ? '' : payeeCellText(row.line, col, lines, categories))
    setBulk(false)
    setPick(0)
    setNavigated(false)
    setMode('insert')
  }

  /** `c` over a selection: one 類型 or 合併到 for every payee selected. */
  function changeSelection(range: Range) {
    if (column !== 'merge' && column !== 'kind')
      return say(
        '名稱一次改一個；選取的可以一起改「類型」或「合併到」',
        'error',
      )
    const why = locked()
    if (why) return say(why, 'error')
    bulkRows.current = rowsIn(range)
    setEdit('')
    setBulk(true)
    setPick(0)
    setNavigated(false)
    setMode('insert')
  }

  const own =
    mode === 'insert' && current?.kind === 'payee' && !bulk
      ? payeeCellText(current.line, column, lines, categories)
      : ''

  function suggestions(): Array<Suggestion> {
    if (mode !== 'insert') return []
    if (column === 'kind')
      return rank(kindChoices, edit === own ? '' : edit, (c) => c.text).map(
        (c) => ({ value: c.text, label: c.text, hint: c.hint }),
      )
    if (column !== 'merge') return []
    const exclude = new Set(
      bulk ? payeeIds(bulkRows.current) : current ? [current.line.id] : [],
    )
    const choices = lines.filter((l) => stays(l) && !exclude.has(l.id))
    return rankCell(choices, edit, own || null, (l) => l.name, 50).map((l) => ({
      value: l.id,
      label: l.name,
      hint: `${l.base.transactionCount} 筆`,
    }))
  }

  function takenIndex(options: Array<Suggestion>): number {
    if (options.length === 0) return -1
    if (navigated) return Math.min(pick, options.length - 1)
    if (edit === '' || edit === own) return -1
    const exact = options.findIndex((o) => o.label === edit)
    return exact >= 0 ? exact : 0
  }

  /** What Enter keeps: the name moved to or typed; nothing typed is none. */
  function chosenText(): string {
    const options = suggestions()
    const i = takenIndex(options)
    return i >= 0 ? options[i].label : edit
  }

  function commitCell(value: string, picked = navigated): boolean {
    if (!current) return false
    if (!picked && edit === own && !bulk) return true
    const ids = bulk ? payeeIds(bulkRows.current) : [current.line.id]
    let next: Array<PayeeLine> | string
    if (column === 'name') next = renamePayee(lines, current.line.id, value)
    else if (column === 'kind') next = setKind(lines, ids, value)
    else if (value.trim() === '') next = mergeInto(lines, ids, null)
    else {
      const target = mergeTarget(lines, value)
      next =
        typeof target === 'string' ? target : mergeInto(lines, ids, target.id)
    }
    if (typeof next === 'string') {
      say(next, 'error')
      return false
    }
    if (next.some((l, i) => l !== lines[i])) change(next)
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
      (l) => l.id !== except && !problems.has(l.id) && isPayeeChanged(l),
    )
    if (sending.length === 0) {
      if (!standard) say('沒有需要儲存的變更')
      return true
    }
    const sent = new Map(sending.map((l) => [l.id, JSON.stringify(l)]))
    setSaving(true)
    try {
      const { data, error, response } = await api.POST(
        '/budgets/{budgetId}/payees/batch',
        { params: { path: { budgetId } }, body: payeeBatch(sending) },
      )
      if (response.status === 422 && error && 'errors' in error) {
        const found = new Map<string, Problem>()
        for (const p of error.errors)
          if (!found.has(p.id))
            found.set(p.id, {
              field: p.field,
              message: payeeProblemMessages[p.code] ?? errorCodeMessage(p.code),
            })
        setProblems(found)
        const first = [...found.entries()][0]
        const name = lines.find((l) => l.id === first[0])?.name ?? ''
        say(
          `${found.size} 個有問題，沒有儲存：「${name}」${first[1].message}`,
          'error',
        )
        return false
      }
      if (!data) {
        say(apiErrorMessage(error), 'error')
        return false
      }
      const fresh = await reload()
      // What changed while saving waits for the next save.
      const left = latest.current.filter(
        (l) => isPayeeChanged(l) && sent.get(l.id) !== JSON.stringify(l),
      )
      setLines(mergeSavedPayees(fresh, left))
      setProblems(new Map())
      if (!standard) history.current = { undo: [], redo: [] }
      if (standard) setSavedAt(Date.now())
      else {
        const parts = [
          data.renamed && `改名 ${data.renamed}`,
          data.kinds && `類型 ${data.kinds}`,
          data.merged && `合併 ${data.merged}`,
          data.deleted && `刪除 ${data.deleted}`,
          data.forgotten && `不再對應 ${data.forgotten} 家公司`,
        ].filter(Boolean)
        say(`已儲存：${parts.join('、') || '沒有變更'}`)
      }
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
    change(payeeLines(fresh))
    setProblems(new Map())
    say('已放棄所有未儲存的變更（u 可以復原）')
  }

  async function runCommand(raw: string) {
    const cmd = raw.trim()
    const of = commandRows.current
    commandRows.current = null
    setMode('normal')
    setCommand('')
    const merge = /^merge(?:\s+(.*))?$/.exec(cmd) as
      | [string, string | undefined]
      | null
    if (cmd === 'w') await save()
    else if (cmd === 'wq' || cmd === 'x') {
      if (await save()) onQuit()
    } else if (cmd === 'q') {
      if (dirty > 0 && !standard)
        say(`還有 ${dirty} 個未儲存（:w 儲存，:q! 放棄並離開）`, 'error')
      else onQuit()
    } else if (cmd === 'q!') {
      writeDraft(key, null)
      onQuit()
    } else if (cmd === 'e!') await discard()
    else if (merge) mergeRows(of ?? targetRows(), (merge[1] ?? '').trim())
    else if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^\d+$/.test(cmd)) moveTo(Number(cmd) - 1, cursor.col)
    else if (cmd) say(`不認得的指令：${cmd}`, 'error')
  }

  // ---------- keys

  function endVisual() {
    setMode('normal')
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
    if (p.op) {
      const op = p.op + k
      const ids = payeeIds(targetRows())
      switch (op) {
        case 'dd':
          return done(() =>
            removeRows(
              rowsIn({ from: cursor.row, to: clamp(cursor.row + count - 1) }),
            ),
          )
        case 'gg':
          return done(() => moveTo(p.count ? count - 1 : 0, cursor.col))
        case 'gx':
          return done(() => openTransactions(current))
        case 'za':
        case 'zo':
        case 'zc': {
          // On a company's line, its payee's.
          const of = current?.kind === 'seller' ? [current.line.id] : ids
          return done(() => {
            setOpen(of, op === 'za' ? 'toggle' : op === 'zo' ? 'open' : 'close')
            if (visual) endVisual()
          })
        }
        case 'zR':
          return done(() =>
            setOpenIds(
              new Set(
                lines.filter((l) => l.base.sellers.length > 0).map((l) => l.id),
              ),
            ),
          )
        case 'zM':
          return done(() => {
            setOpenIds(new Set())
            if (current?.kind === 'seller') {
              const parent = payeeRows(lines, new Set(), keep).findIndex(
                (r) => r.line.id === current.line.id,
              )
              setCursor((c) => ({ ...c, row: Math.max(0, parent) }))
            }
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
        return done(() => moveTo(cursor.row, payeeColumns.length - 1))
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
          commandRows.current = null
          if (visual && selection) {
            commandRows.current = rowsIn(selection)
            endVisual()
          }
          setCommand('')
          setMode('command')
        })
      case '?':
        return done(() => setHelp(true))
      case '/':
        return done(() => {
          if (visual) endVisual()
          filterInput.current?.focus()
          filterInput.current?.select()
        })
      case '<C-s>':
      case '<D-s>':
        return done(() => {
          if (visual) endVisual()
          void save()
        })
    }
    if (visual) {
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
        case 'x':
          return done(() => {
            if (selection) removeRows(rowsIn(selection))
            endVisual()
          })
        case 'c':
        case 's':
          return done(() => {
            if (selection) changeSelection(selection)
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
      case 'O':
        return done(() =>
          say('收付款對象在帳戶明細輸入新的名稱時建立，這裡整理它們'),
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

  function leaveInsert() {
    setMode('normal')
    setBulk(false)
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
      case '<Esc>':
        if (!navigated && edit === own && !bulk) leaveInsert()
        else if (commitCell(chosenText())) leaveInsert()
        return true
      case '<Tab>':
      case '<S-Tab>':
        if (commitCell(chosenText())) {
          leaveInsert()
          if (!bulk) {
            // On to the next cell that is typed in (名稱, 類型, 合併到).
            const step = k === '<Tab>' ? 1 : -1
            let to = cursor.col + step
            while (payeeColumns[to] && !typed.has(payeeColumns[to])) to += step
            if (payeeColumns[to]) startInsertAt(cursor.row, to)
            else moveTo(cursor.row, cursor.col + step)
          }
        }
        return true
      case '<C-c>':
        leaveInsert()
        say('已取消編輯')
        return true
      case '<C-s>':
      case '<D-s>':
        if (commitCell(chosenText())) {
          leaveInsert()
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

  function rowKey(r: PayeeRow): string {
    return r.kind === 'payee' ? r.line.id : `${r.line.id}/${r.seller.taxId}`
  }

  function tickRange(from: number, to: number) {
    const lo = clamp(Math.min(from, to))
    const hi = clamp(Math.max(from, to))
    setTicked(new Set(rows.slice(lo, hi + 1).map(rowKey)))
  }

  function toggleTick(index: number) {
    const row = rows.at(index)
    if (!row) return
    const next = new Set(ticked)
    const k = rowKey(row)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    setTicked(next)
    tickFrom.current = index
  }

  function leaveCell(): boolean {
    if (mode !== 'insert') return true
    if (!commitCell(chosenText())) return false
    leaveInsert()
    return true
  }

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
      setCaretPoint({ x: click.x, y: click.y })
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
          setTicked(new Set(rows.map(rowKey)))
          return true
        case 's':
          tried.current = ''
          void save()
          return true
        case 'f':
          filterInput.current?.focus()
          filterInput.current?.select()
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
        setCaretPoint(null)
        startInsertAt(cursor.row, cursor.col)
        return true
      case ' ':
        toggleTick(cursor.row)
        return true
      case 'Delete':
      case 'Backspace':
        removeRows(targetRows())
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
    if (
      [...e.key].length === 1 &&
      typed.has(column) &&
      current?.kind === 'payee'
    ) {
      setCaretPoint(null)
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
        leaveInsert()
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
          leaveInsert()
          moveTo(cursor.row + (down ? 1 : -1), cursor.col)
        }
        return true
      }
      case 'Tab':
      case 'Enter':
        if (commitCell(chosenText())) leaveInsert()
        return true
      case 'Escape':
        return runInsert('<C-c>')
    }
    return false
  }

  function onContextLine(e: React.MouseEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-line]')
    const index = el ? Number(el.dataset.line) : -1
    if (index < 0 || !rows[index] || !leaveCell()) return
    if (standard) {
      if (!ticked.has(rowKey(rows[index]))) setTicked(new Set())
    } else if (mode === 'visual') {
      if (selection && index >= selection.from && index <= selection.to) return
      endVisual()
    }
    setCursor((c) => ({ ...c, row: index }))
  }

  function lineMenu() {
    const of = targetRows()
    const ids = payeeIds(of)
    const one = of.length === 1 ? of[0] : null
    const companies = of.filter((r) => r.kind === 'seller').length
    const merged = lines.filter((l) => ids.includes(l.id) && l.mergeInto)
    const withSellers = lines.filter(
      (l) => ids.includes(l.id) && l.base.sellers.length > 0,
    )
    const deleted = lines.filter((l) => ids.includes(l.id) && l.deleted)
    const act = (run: () => unknown) => () => {
      if (mode === 'visual') endVisual()
      void run()
    }
    const keys = (vim: string, plain?: string) => {
      const label = standard ? plain : vim
      return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
    }
    const index = one ? rows.indexOf(one) : -1
    return (
      <ContextMenuContent
        className="w-60"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (mode !== 'insert' && mode !== 'command')
            gridRef.current?.focus({ preventScroll: true })
        }}
      >
        {one?.kind === 'payee' && (
          <>
            <ContextMenuItem
              disabled={locked() !== null || one.line.deleted}
              onSelect={act(() => {
                setCaretPoint(null)
                startInsertAt(index, nameCol)
              })}
            >
              改名…{keys('i', 'Enter')}
            </ContextMenuItem>
            <ContextMenuItem
              disabled={locked() !== null || one.line.deleted}
              onSelect={act(() => {
                setCaretPoint(null)
                startInsertAt(index, mergeCol)
              })}
            >
              合併到…
            </ContextMenuItem>
          </>
        )}
        {ids.length > 1 && (
          <ContextMenuItem
            disabled={locked() !== null}
            onSelect={act(() => mergeRows(of, ''))}
          >
            合併這 {ids.length} 個（留下交易最多的）{keys(':merge')}
          </ContextMenuItem>
        )}
        {merged.length > 0 && (
          <ContextMenuItem
            disabled={locked() !== null}
            onSelect={act(() => {
              const next = mergeInto(
                lines,
                merged.map((l) => l.id),
                null,
              )
              if (typeof next === 'string') say(next, 'error')
              else change(next)
            })}
          >
            不合併{merged.length > 1 ? ` ${merged.length} 個` : ''}
          </ContextMenuItem>
        )}
        {ids.length > 0 && (
          <>
            <ContextMenuSeparator />
            {kindChoices.map((c) => (
              <ContextMenuItem
                key={c.text}
                disabled={locked() !== null}
                onSelect={act(() => {
                  const next = setKind(
                    lines,
                    ids.filter((id) =>
                      lines.some((l) => l.id === id && stays(l)),
                    ),
                    c.text,
                  )
                  if (typeof next === 'string') say(next, 'error')
                  else if (next.some((l, i) => l !== lines[i])) change(next)
                })}
              >
                {c.text === '自動' ? '類型照自動判斷' : `標成${c.text}`}
                {ids.length > 1 ? ` ${ids.length} 個` : ''}
              </ContextMenuItem>
            ))}
            <ContextMenuSeparator />
          </>
        )}
        {withSellers.length > 0 && (
          <ContextMenuItem
            onSelect={act(() =>
              setOpen(
                withSellers.map((l) => l.id),
                'toggle',
              ),
            )}
          >
            {withSellers.some((l) => !open.has(l.id))
              ? '展開發票公司'
              : '收合發票公司'}
            {keys('za')}
          </ContextMenuItem>
        )}
        {one && (
          <ContextMenuItem
            disabled={one.line.base.transactionCount === 0}
            onSelect={act(() => openTransactions(one))}
          >
            看交易{keys('gx')}
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        {companies > 0 && (
          <ContextMenuItem
            variant="destructive"
            disabled={locked() !== null}
            onSelect={act(() =>
              removeRows(of.filter((r) => r.kind === 'seller')),
            )}
          >
            發票不再猜這個名稱
            {companies > 1 ? ` ${companies} 家` : ''}
            {keys('dd', 'Delete')}
          </ContextMenuItem>
        )}
        {ids.length > 0 && (
          <ContextMenuItem
            variant="destructive"
            disabled={locked() !== null}
            onSelect={act(() =>
              removeRows(of.filter((r) => r.kind === 'payee')),
            )}
          >
            {deleted.length === ids.length ? '取消刪除' : '刪除'}
            {ids.length > 1 ? ` ${ids.length} 個` : ''}
            {keys('dd', 'Delete')}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    )
  }

  const feed = useKeyFeed(keymap, 'payees', (k) => {
    if (mode === 'insert') return runInsert(k)
    if (mode === 'command') return runCommandKey(k)
    return runNormal(k)
  })

  // ---------- render

  const options = suggestions()
  const problem = current ? problems.get(current.line.id) : undefined
  const line =
    mode === 'command'
      ? null
      : (message ??
        (problem
          ? { text: problem.message, tone: 'error' as const }
          : current?.kind === 'payee' && isPayeeChanged(current.line)
            ? { text: payeeHint(current.line, lines), tone: 'info' as const }
            : null))
  const { width } = layout
  const ids = rows.map(rowKey)

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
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
                  ...(payeeIds(targetRows()).length > 1
                    ? [
                        {
                          label: '合併',
                          run: () => mergeRows(targetRows(), ''),
                        },
                      ]
                    : []),
                  {
                    label: '刪除',
                    run: () => removeRows(targetRows()),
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
        aria-label="收付款對象"
        aria-rowcount={rows.length}
        data-pane="payees"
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
              <div style={{ width }} className="relative">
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
                  {payeeColumns.map((c) => (
                    <span
                      key={c}
                      role="columnheader"
                      className={cn(
                        'flex items-center px-2',
                        c === 'count' && 'justify-end',
                      )}
                    >
                      {payeeLabels[c]}
                    </span>
                  ))}
                </div>

                {rows.length === 0 && (
                  <p className="px-4 py-6 text-sm text-muted-foreground">
                    {lines.length === 0
                      ? '還沒有收付款對象。在帳戶明細記一筆交易時輸入名稱，就會出現在這裡。'
                      : '沒有符合篩選的收付款對象。'}
                  </p>
                )}

                <div
                  style={{ height: rows.length * ROW_HEIGHT }}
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

                  {rows.map((row, index) => (
                    <PayeeRowView
                      key={ids[index]}
                      row={row}
                      index={index}
                      lines={lines}
                      categories={categories}
                      template={layout.template}
                      active={index === cursor.row}
                      problem={problems.get(row.line.id)}
                      ticked={standard ? ticked.has(ids[index]) : null}
                      onTick={(shift) => {
                        if (!leaveCell()) return
                        if (shift) tickRange(tickFrom.current, index)
                        else toggleTick(index)
                      }}
                      onToggle={() => {
                        if (!leaveCell()) return
                        setCursor((c) => ({ ...c, row: index }))
                        setOpen([row.line.id], 'toggle')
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
                        left: layout.lefts[column],
                        width: layout.widths[column],
                      }}
                    >
                      <CellEditor
                        inputRef={inputRef}
                        value={edit}
                        label={
                          bulk
                            ? `${payeeLabels[column]}（選取的對象）`
                            : payeeLabels[column]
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
                          if (commitCell(options[i].label, true)) leaveInsert()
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
        extra={payeeStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={payeeKeys}
      />

      <div className="flex h-8 shrink-0 items-center font-mono text-sm">
        {mode === 'command' ? (
          <CommandLine
            value={command}
            onChange={setCommand}
            onKeyDown={feed.onTextKeyDown}
            commands={COMMANDS}
            prompt={commandRows.current ? ":'<,'>" : ':'}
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
            {standard
              ? '點「名稱」改名、「合併到」合併 · 右鍵更多動作 · 改完自動儲存'
              : 'i 改名 · 合併到 填要併入的名稱 · dd 刪除 · za 發票公司 · / 篩選 · :w 儲存 · ? 快捷鍵'}
          </span>
        )}
      </div>
    </div>
  )
}

/** A line of the grid: a payee, or a company learned for it under it. */
function PayeeRowView({
  row,
  index,
  lines,
  categories,
  template,
  active,
  problem,
  ticked,
  onTick,
  onToggle,
  onPick,
}: {
  row: PayeeRow
  index: number
  lines: Array<PayeeLine>
  categories: Map<string, { path: string }>
  /** The grid's columns (`Layout.template`). */
  template: string
  /** The cursor is on it: its arrow shows without the mouse. */
  active: boolean
  problem: Problem | undefined
  /** Standard mode's tick box: whether it is ticked; null in Vim mode. */
  ticked: boolean | null
  onTick: (shift: boolean) => void
  onToggle: () => void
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
  const l = row.line
  const cell = 'flex items-center overflow-hidden px-2 whitespace-nowrap'
  const forgotten =
    row.kind === 'seller' && l.forgotten.includes(row.seller.taxId)
  const status = payeeStatus(l)
  const marker =
    row.kind === 'seller'
      ? forgotten
        ? '-'
        : ''
      : problem
        ? '!'
        : l.deleted
          ? '-'
          : l.mergeInto
            ? '→'
            : status === 'changed'
              ? '~'
              : ''
  const hasSellers = row.kind === 'payee' && l.base.sellers.length > 0
  const open = row.kind === 'payee' && row.open

  function content(c: PayeeColumn, col: number): React.ReactNode {
    const bad =
      row.kind === 'payee' &&
      problem &&
      (problem.field === c ||
        (problem.field === 'mergeInto' && c === 'merge') ||
        (problem.field === '' && c === 'name')) &&
      'text-destructive'
    if (row.kind === 'seller') {
      const text =
        c === 'name'
          ? companyShort(row.seller.name)
          : c === 'merge'
            ? forgotten
              ? '不再對應'
              : ''
            : c === 'sellers'
              ? `${row.seller.name}　統編 ${row.seller.taxId}`
              : ''
      return (
        <span
          key={c}
          data-col={col}
          className={cn(
            cell,
            'text-muted-foreground',
            c === 'name' && 'pl-6',
            c === 'merge' && 'text-xs text-destructive',
            forgotten && c !== 'merge' && 'line-through',
          )}
          title={c === 'sellers' ? text : undefined}
        >
          <span className="truncate">{text}</span>
        </span>
      )
    }
    const text = payeeCellText(l, c, lines, categories)
    return (
      <span
        key={c}
        data-col={col}
        className={cn(
          cell,
          c === 'count' && 'amount justify-end text-muted-foreground',
          (c === 'sellers' || c === 'category') && 'text-muted-foreground',
          c === 'merge' && 'text-kraft',
          c === 'kind' && kindGuessed(l) && 'text-muted-foreground',
          bad,
        )}
        title={
          c === 'kind' && kindGuessed(l)
            ? `自動判斷是${text}（${l.base.kindGuess === 'person' ? '分帳的朋友、群組成員或還款的對象' : '有學到發票公司'}）；i 可以改`
            : c === 'sellers' && l.base.sellers.length > 0
              ? l.base.sellers
                  .map((s) => `${s.name}　統編 ${s.taxId}`)
                  .join('\n')
              : c === 'name' && l.name !== l.base.name
                ? `原名「${l.base.name}」`
                : undefined
        }
      >
        <span className="truncate">{text}</span>
      </span>
    )
  }

  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      data-row-id={row.kind === 'payee' ? l.id : undefined}
      data-line={index}
      className={cn(
        'group/row absolute inset-x-0 grid border-b border-rule/60 text-sm leading-normal',
        row.kind === 'payee' &&
          (l.deleted || l.mergeInto) &&
          'text-muted-foreground',
        row.kind === 'payee' && l.deleted && 'line-through',
        ticked && 'bg-kraft/15',
        ticked !== null && 'cursor-text',
      )}
      style={{
        top: index * ROW_HEIGHT,
        height: ROW_HEIGHT,
        gridTemplateColumns: template,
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
          'flex items-center justify-center gap-1 font-mono text-xs',
          problem || l.deleted || forgotten ? 'text-destructive' : 'text-kraft',
          ticked !== null && 'cursor-pointer',
        )}
        title={
          problem?.message ??
          (row.kind === 'payee' && status !== 'clean'
            ? payeeHint(l, lines)
            : forgotten
              ? ':w 後這家公司的發票不再猜這個名稱'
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
        {/* Fixed slots, so the arrow showing under the mouse moves nothing. */}
        <span className="flex w-3.5 shrink-0 justify-center">{marker}</span>
        {hasSellers ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? '收合發票公司' : '展開發票公司'}
            aria-expanded={open}
            title={
              ticked === null
                ? open
                  ? '收合（za）'
                  : '展開發票公司（za）'
                : open
                  ? '收合'
                  : '展開發票公司'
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
        ) : (
          <span className="w-3 shrink-0" />
        )}
      </span>
      {payeeColumns.map((c, col) => content(c, col))}
    </div>
  )
}
