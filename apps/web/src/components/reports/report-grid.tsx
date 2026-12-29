import { ChevronDownIcon, ChevronRightIcon, KeyboardIcon } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { CommandLine } from '#/components/command-line'
import { Hints } from '#/components/hints'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '#/components/ui/context-menu'
import { commandsOf } from '#/lib/commands'
import { setEditorStatus } from '#/lib/editorStatus'
import { gridLayout } from '#/lib/grid-layout'
import { formatAmount } from '#/lib/money'
import { movePane, windowDirection } from '#/lib/panes'
import { useStandardMode } from '#/lib/preferences'
import {
  chartOf,
  isOpen,
  parentLine,
  percent,
  periodHead,
  periodLabel,
  reportBys,
  reportKinds,
  summaryColumns,
  summaryValue,
  visibleLines,
} from '#/lib/report'
import { cn } from '#/lib/utils'
import { KeyHelp, reportKeys, reportStandard } from '../register/key-help'
import { useGridScroll } from '../register/use-grid-scroll'
import { useKeyFeed } from '../register/use-key-feed'
import { ChartAxis, ChartReadout, ReportChart } from './report-chart'
import type { GridLayout } from '#/lib/grid-layout'
import type { Key, Keymap } from '#/lib/keymap'
import type {
  Chart,
  ReportLine,
  ReportPeriod,
  ReportView,
  SummaryColumn,
} from '#/lib/report'

// The 報表 page's grid (ADR-238): a line per category, label, payee or
// account under its heading, a column per period, and over the columns a
// chart of the line the cursor is on, each bar standing on its period. It
// only shows: gx (Enter, a double click) opens the transactions behind a
// number, which is where they are changed. Lines mean what
// `src/lib/report.ts` says.

const ROW_HEIGHT = 32
const NAME = 'name'
/** The name column: wide enough for the chart's figures over it. */
const NAME_WIDTH = 260
const NAME_NARROWEST = 208
/** A character of the amounts, and a cell's padding. */
const CHAR = 8.45
const PADDING = 18
/** The widest a period gets: past it the bars stand too far apart. */
const PERIOD_WIDEST = 168
const CHART_HEIGHT = 168
/** On a low window, so lines still show under it. */
const CHART_LOW = 140

type Layout = GridLayout<string>

interface Message {
  text: string
  tone: 'info' | 'error'
}

/** The `:` commands of the page, from its `?` reference. */
const COMMANDS = commandsOf(reportKeys)

const amountWidth = (values: Array<number>, minorUnits: number) =>
  Math.ceil(
    Math.max(...values.map((v) => formatAmount(v, minorUnits).length), 7) *
      CHAR,
  ) + PADDING

/** What a cell of a period shows: a shared budget's part as money taken from it. */
const cellAmount = (l: ReportLine, i: number) =>
  l.shares ? -l.amounts[i] || 0 : l.amounts[i]

function layoutOf(
  lines: Array<ReportLine>,
  periods: Array<ReportPeriod>,
  sums: Array<SummaryColumn>,
  minorUnits: number,
  room: number,
): Layout {
  const ids = periods.map((p) => p.from)
  const each = amountWidth(
    lines.flatMap((l) => l.amounts),
    minorUnits,
  )
  const widths: Record<string, number> = { [NAME]: NAME_WIDTH }
  const narrowest: Record<string, number> = { [NAME]: NAME_NARROWEST }
  const stretch: Record<string, number> = { [NAME]: 0.1 }
  for (const id of ids) {
    widths[id] = Math.max(each, 96)
    narrowest[id] = each
    stretch[id] = 0.9 / ids.length
  }
  for (const c of sums)
    widths[c.key] = c.ratio
      ? 64
      : amountWidth(
          lines.map((l) => summaryValue(l, c.key) ?? 0),
          minorUnits,
        )
  const most =
    NAME_WIDTH +
    ids.length * PERIOD_WIDEST +
    sums.reduce((all, c) => all + widths[c.key], 0)
  return gridLayout({
    columns: [NAME, ...ids, ...sums.map((c) => c.key)],
    widths,
    narrowest,
    stretch,
    gutter: 0,
    room: Math.min(room, most),
  })
}

interface Place {
  /** By what they are, so they stay through another range, step or filter. */
  line: string | null
  col: string | null
}

/** Where each budget's reports were left, to come back to from a cell's transactions. */
const places = new Map<
  string,
  { cursor: Place; toggled: ReadonlySet<string> }
>()

export function ReportGrid({
  budgetId,
  view,
  asked,
  lines,
  periods,
  minorUnits,
  keymap,
  empty,
  waiting,
  filterInput,
  onView,
  onFilter,
  onOpenTransactions,
  onQuit,
}: {
  budgetId: string
  /** What the lines are of. */
  view: ReportView
  /** The report the address asks for, ahead of the lines while it loads. */
  asked: ReportView['report']
  lines: Array<ReportLine>
  periods: Array<ReportPeriod>
  minorUnits: number
  keymap: Keymap
  /** What is said when there are no lines. */
  empty: string
  /** Another report is on its way: this one is the one before. */
  waiting: boolean
  /** The filter bar's field, which `/` goes to. */
  filterInput: React.RefObject<HTMLInputElement | null>
  onView: (change: Partial<ReportView>) => void
  /** Applies a query, keeping the range with null; an error message, or null. */
  onFilter: (q: string | null) => string | null
  /** gx: the transactions behind a cell (null: every period); why not, or null. */
  onOpenTransactions: (
    line: ReportLine,
    period: ReportPeriod | null,
  ) => string | null
  onQuit: () => void
}) {
  const standard = useStandardMode()
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [cursor, setCursor] = useState<Place>(
    () => places.get(budgetId)?.cursor ?? { line: null, col: null },
  )
  const [toggled, setToggled] = useState<ReadonlySet<string>>(
    () => places.get(budgetId)?.toggled ?? new Set(),
  )
  const [mode, setMode] = useState<'normal' | 'command'>('normal')
  const [command, setCommand] = useState('')
  const [message, setMessage] = useState<Message | null>(null)
  const [help, setHelp] = useState(false)

  const gridRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pending = useRef({ count: '', op: '' })

  const rows = visibleLines(lines, toggled)
  const sums = summaryColumns(view.report)
  const layout = layoutOf(lines, periods, sums, minorUnits, size.width)
  const columns = [
    NAME,
    ...periods.map((p) => p.from),
    ...sums.map((c) => c.key),
  ]
  const row = Math.max(
    0,
    rows.findIndex((l) => l.id === cursor.line),
  )
  // The newest period until the cursor is taken elsewhere.
  const col = columns.includes(cursor.col ?? '')
    ? columns.indexOf(cursor.col ?? '')
    : periods.length
  const current = rows.at(row)
  const column = columns[col]
  const at = col >= 1 && col <= periods.length ? col - 1 : null
  const width = Math.max(layout.width, size.width)

  const scroll = useGridScroll(scrollRef, {
    line: row,
    // The newest period is shown with the sums after it.
    across:
      col === 0 || rows.length === 0
        ? null
        : {
            left: layout.lefts[column],
            width:
              at === periods.length - 1
                ? layout.width - layout.lefts[column]
                : layout.widths[column],
            pinned: layout.widths[NAME],
          },
  })
  useEffect(() => {
    setEditorStatus({ mode, dirty: 0, standard })
  }, [mode, standard])
  useEffect(() => () => setEditorStatus(null), [])
  useEffect(() => {
    places.set(budgetId, { cursor, toggled })
  }, [budgetId, cursor, toggled])
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const observer = new ResizeObserver(() =>
      setSize({ width: el.clientWidth, height: el.clientHeight }),
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (mode === 'normal' && !help)
      gridRef.current?.focus({ preventScroll: true })
  }, [mode, help])

  function say(text: string, tone: Message['tone'] = 'info') {
    setMessage({ text, tone })
  }

  function moveTo(toRow: number, toCol: number) {
    const line = rows.at(Math.max(0, Math.min(toRow, rows.length - 1)))
    const c = Math.max(0, Math.min(toCol, columns.length - 1))
    setCursor({ line: line?.id ?? null, col: columns[c] })
  }

  // ---------- operations on lines by id (ADR-154)

  /** `za`, `zo`, `zc`: what is under a line shown or hidden; on one with nothing under it, `zc` and `za` fold the line it is under. */
  function fold(id: string, how: 'toggle' | 'open' | 'close') {
    const line = lines.find((l) => l.id === id)
    if (!line) return
    const open = line.hasChildren && isOpen(line, toggled)
    const of =
      how !== 'open' && !(how === 'close' ? open : line.hasChildren)
        ? parentLine(lines, id)
        : line
    if (!of?.hasChildren) return say('底下沒有子類別')
    if (how === 'open' ? !open : isOpen(of, toggled) || how === 'toggle') {
      const next = new Set(toggled)
      if (next.has(of.id)) next.delete(of.id)
      else next.add(of.id)
      setToggled(next)
    }
    // Folded, the cursor goes to the line it was under.
    if (of !== line) setCursor((c) => ({ ...c, line: of.id }))
  }

  /** `zR`, `zM`: every line shown, or only the headings and what is right under them. */
  function foldAll(open: boolean) {
    setToggled(
      new Set(
        open
          ? lines
              .filter((l) => l.kind === 'line' && l.hasChildren)
              .map((l) => l.id)
          : [],
      ),
    )
    // The cursor goes up to a line that is still shown.
    if (!open && current && current.depth > 1) {
      const above = lines
        .slice(0, lines.indexOf(current))
        .findLast((l) => l.depth === 1)
      if (above) setCursor((c) => ({ ...c, line: above.id }))
    }
  }

  function openTransactions(line: ReportLine | undefined, period = at) {
    if (!line) return
    const why = onOpenTransactions(
      line,
      period === null ? null : periods[period],
    )
    if (why) say(why)
  }

  function nextReport(step: 1 | -1) {
    const i = reportKinds.findIndex((k) => k.value === asked)
    const n = reportKinds.length
    onView({ report: reportKinds[(i + step + n) % n].value })
  }

  // ---------- commands

  function runCommand(raw: string) {
    const cmd = raw.trim()
    setMode('normal')
    setCommand('')
    setMessage(null)
    const [name, ...rest] = cmd.split(/\s+/)
    const args = rest.join(' ')
    switch (name) {
      case '':
        return
      case 'activity':
        return onView({ report: 'activity' })
      case 'networth':
        return onView({ report: 'netWorth' })
      case 'budget':
        return onView({ report: 'budget' })
      case 'month':
      case 'quarter':
      case 'year':
        return onView({ step: name })
      case 'by': {
        const by = reportBys.find((b) => b.value === args)
        if (!by)
          return say(':by 後面是 category、label、payee 或 account', 'error')
        // Only 收支 has a choice of lines.
        return onView({ report: 'activity', by: by.value })
      }
      case 'filter': {
        if (!args) {
          filterInput.current?.focus()
          filterInput.current?.select()
          return
        }
        const why = onFilter(args)
        if (why) say(why, 'error')
        return
      }
      case 'nofilter':
        onFilter(null)
        return
      case 'q':
      case 'q!':
        return onQuit()
    }
    if (/^winc(md)? [hjkl]$/.test(cmd)) {
      const dir = windowDirection(cmd.slice(-1))
      if (dir) movePane(dir, gridRef.current)
    } else if (/^\d+$/.test(cmd)) moveTo(Number(cmd) - 1, col)
    else say(`不認得的指令：${cmd}`, 'error')
  }

  // ---------- keys

  function runNormal(k: Key): boolean {
    const p = pending.current
    if (/^[0-9]$/.test(k) && !(k === '0' && p.count === '')) {
      p.count += k
      return true
    }
    const count = Math.max(1, Number(p.count || '1'))
    const done = (fn: () => void): true => {
      setMessage(null)
      fn()
      pending.current = { count: '', op: '' }
      return true
    }
    if (p.op) {
      switch (p.op + k) {
        case 'gg':
          return done(() => moveTo(p.count ? count - 1 : 0, col))
        case 'gx':
          return done(() => openTransactions(current))
        case 'gt':
          return done(() => nextReport(1))
        case 'gT':
          return done(() => nextReport(-1))
        case 'za':
          return done(() => current && fold(current.id, 'toggle'))
        case 'zo':
          return done(() => current && fold(current.id, 'open'))
        case 'zc':
          return done(() => current && fold(current.id, 'close'))
        case 'zR':
          return done(() => foldAll(true))
        case 'zM':
          return done(() => foldAll(false))
      }
      const dir = p.op === '<C-w>' ? windowDirection(k) : null
      if (dir) return done(() => movePane(dir, gridRef.current))
      pending.current = { count: '', op: '' }
      return true
    }
    switch (k) {
      case 'j':
      case '<Down>':
        return done(() => moveTo(row + count, col))
      case 'k':
      case '<Up>':
        return done(() => moveTo(row - count, col))
      case 'l':
      case '<Right>':
      case 'w':
      case '<Tab>':
        return done(() => moveTo(row, col + count))
      case 'h':
      case '<Left>':
      case 'b':
      case '<S-Tab>':
        return done(() => moveTo(row, col - count))
      case '0':
      case '^':
        return done(() => moveTo(row, 0))
      case '$':
        return done(() => moveTo(row, columns.length - 1))
      case 'G':
        return done(() => moveTo(p.count ? count - 1 : rows.length - 1, col))
      case '<C-d>':
        return done(() => moveTo(row + scroll.half(), col))
      case '<C-u>':
        return done(() => moveTo(row - scroll.half(), col))
      case '<C-f>':
      case '<PageDown>':
        return done(() => moveTo(row + scroll.page(), col))
      case '<C-b>':
      case '<PageUp>':
        return done(() => moveTo(row - scroll.page(), col))
      case '<C-e>':
      case '<C-y>':
        return done(() => {
          const to = scroll.scrollLines(k === '<C-e>' ? count : -count)
          if (to !== null) moveTo(to, col)
        })
      case 'g':
      case 'z':
      case '<C-w>':
        pending.current = { count: p.count, op: k }
        return true
      case '<CR>':
        return done(() => openTransactions(current))
      case ':':
        return done(() => {
          setCommand('')
          setMode('command')
        })
      case '?':
        return done(() => setHelp(true))
      case '/':
        return done(() => {
          filterInput.current?.focus()
          filterInput.current?.select()
        })
      case 'i':
      case 'a':
      case 'c':
      case 's':
      case 'o':
      case 'O':
      case 'd':
        return done(() =>
          say('報表是算出來的，不能在這裡改：gx 打開這個數字的交易再改'),
        )
      case '<Esc>':
        return done(() => {})
      default:
        pending.current = { count: '', op: '' }
        return false
    }
  }

  function runCommandKey(k: Key): boolean {
    switch (k) {
      case '<CR>':
        runCommand(command)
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

  const feed = useKeyFeed(keymap, 'reports', (k) =>
    mode === 'command' ? runCommandKey(k) : runNormal(k),
  )

  /** Standard mode's keys (ADR-155), calling the same operations. */
  function standardKey(e: React.KeyboardEvent): boolean {
    setMessage(null)
    if (e.ctrlKey || e.metaKey) {
      switch (e.key) {
        case 'f':
          filterInput.current?.focus()
          filterInput.current?.select()
          return true
        case 'Home':
          moveTo(0, col)
          return true
        case 'End':
          moveTo(rows.length - 1, col)
          return true
      }
      return false
    }
    if (e.altKey) return false
    switch (e.key) {
      case 'ArrowDown':
        moveTo(row + 1, col)
        return true
      case 'ArrowUp':
        moveTo(row - 1, col)
        return true
      case 'ArrowRight':
        moveTo(row, col + 1)
        return true
      case 'ArrowLeft':
        moveTo(row, col - 1)
        return true
      case 'Tab':
        moveTo(row, col + (e.shiftKey ? -1 : 1))
        return true
      case 'Home':
        moveTo(row, 0)
        return true
      case 'End':
        moveTo(row, columns.length - 1)
        return true
      case 'PageDown':
        moveTo(row + scroll.page(), col)
        return true
      case 'PageUp':
        moveTo(row - scroll.page(), col)
        return true
      case 'Enter':
        openTransactions(current)
        return true
      case ' ':
        if (current) fold(current.id, 'toggle')
        return true
      case ':':
        setCommand('')
        setMode('command')
        return true
    }
    return false
  }

  // ---------- the pointer

  /** The line and column an event is on; null for none. */
  function cellAt(e: React.MouseEvent): { row: number; col: number } | null {
    const target = e.target as HTMLElement
    const line = target.closest<HTMLElement>('[data-line]')
    if (!line) return null
    const cell = target.closest<HTMLElement>('[data-col]')
    return {
      row: Number(line.dataset.line),
      col: cell ? Number(cell.dataset.col) : col,
    }
  }

  function onClick(e: React.MouseEvent) {
    const hit = cellAt(e)
    if (!hit) return
    if (mode === 'command') {
      setMode('normal')
      gridRef.current?.focus({ preventScroll: true })
    }
    setMessage(null)
    moveTo(hit.row, hit.col)
    if ((e.target as HTMLElement).closest('[data-fold]'))
      fold(rows[hit.row].id, 'toggle')
  }

  function onDoubleClick(e: React.MouseEvent) {
    const hit = cellAt(e)
    if (!hit || (e.target as HTMLElement).closest('[data-fold]')) return
    openTransactions(
      rows[hit.row],
      hit.col >= 1 && hit.col <= periods.length ? hit.col - 1 : null,
    )
  }

  const shortcut = (vim: string, plain?: string) => {
    const label = standard ? plain : vim
    return label ? <ContextMenuShortcut>{label}</ContextMenuShortcut> : null
  }

  // ---------- render

  const chart = current ? chartOf(current, lines) : null
  const chartHeight = size.height < 440 ? CHART_LOW : CHART_HEIGHT
  const nameHead =
    view.report === 'netWorth'
      ? '帳戶'
      : view.report === 'budget'
        ? '預算'
        : (reportBys.find((b) => b.value === view.by)?.label ?? '')
  /** What a period's number is, where its name does not say. */
  const cellIs = {
    activity: '',
    netWorth: '每期結束時',
    budget: '分配 − 花費',
  }[view.report]
  const note =
    message ??
    (current?.shares
      ? {
          text: `「${current.name}」和上一層共用預算，這裡是它用掉的`,
          tone: 'info' as const,
        }
      : null)

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div
        ref={gridRef}
        tabIndex={0}
        role="grid"
        aria-label="報表"
        aria-rowcount={rows.length}
        aria-busy={waiting}
        data-pane="reports"
        data-editor
        onKeyDown={
          mode === 'command'
            ? undefined
            : standard
              ? (e) => {
                  if (standardKey(e)) e.preventDefault()
                }
              : feed.onNormalKeyDown
        }
        className="group flex min-h-0 flex-1 flex-col rounded-md border border-rule outline-none"
      >
        <ContextMenu modal={false}>
          <ContextMenuTrigger asChild>
            <div
              ref={scrollRef}
              className={cn(
                'min-h-0 flex-1 overflow-auto transition-opacity',
                waiting && 'opacity-60',
              )}
              onClick={onClick}
              onDoubleClick={onDoubleClick}
              onContextMenu={(e) => {
                const hit = cellAt(e)
                if (hit) moveTo(hit.row, hit.col)
              }}
            >
              {rows.length === 0 ? (
                <p className="px-4 py-6 text-sm text-muted-foreground">
                  {empty}
                </p>
              ) : (
                <div style={{ width }} className="relative">
                  <div data-head className="sticky top-0 z-20 bg-card">
                    {chart && current && size.width > 0 && (
                      <ChartHead
                        name={current.name}
                        chart={chart}
                        layout={layout}
                        periods={periods}
                        view={view}
                        width={width}
                        height={chartHeight}
                        minorUnits={minorUnits}
                        at={at}
                        onPick={(i) => moveTo(row, i + 1)}
                      />
                    )}
                    <div
                      role="row"
                      className="grid border-b border-rule text-xs text-muted-foreground"
                      style={{
                        gridTemplateColumns: layout.template,
                        height: ROW_HEIGHT,
                      }}
                    >
                      <span />
                      <span
                        role="columnheader"
                        className="sticky left-0 z-10 flex items-center justify-between gap-2 border-r border-rule bg-card px-2"
                      >
                        {nameHead}
                        <span className="truncate text-muted-foreground/80">
                          {cellIs}
                        </span>
                      </span>
                      {periods.map((p, i) => (
                        <span
                          key={p.from}
                          role="columnheader"
                          title={periodLabel(view.step, p)}
                          className={cn(
                            'amount flex items-center justify-end px-2',
                            i === at && 'text-foreground',
                          )}
                        >
                          {periodHead(view.step, p)}
                        </span>
                      ))}
                      {sums.map((c, i) => (
                        <span
                          key={c.key}
                          role="columnheader"
                          title={c.title}
                          className={cn(
                            'flex items-center justify-end px-2',
                            i === 0 && 'border-l border-rule',
                          )}
                        >
                          {c.label}
                        </span>
                      ))}
                    </div>
                  </div>
                  {rows.map((l, i) => (
                    <LineView
                      key={l.id}
                      line={l}
                      index={i}
                      open={l.hasChildren && isOpen(l, toggled)}
                      report={view.report}
                      template={layout.template}
                      minorUnits={minorUnits}
                      cursor={i === row ? col : null}
                    />
                  ))}
                </div>
              )}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent
            className="w-60"
            onCloseAutoFocus={(e) => {
              e.preventDefault()
              if (mode === 'normal')
                gridRef.current?.focus({ preventScroll: true })
            }}
          >
            <ContextMenuItem
              disabled={!current || current.kind === 'net'}
              onSelect={() => openTransactions(current)}
            >
              {at === null
                ? '看整段期間的交易'
                : `看 ${periodLabel(view.step, periods[at])}的交易`}
              {shortcut('gx', 'Enter')}
            </ContextMenuItem>
            {at !== null && (
              <ContextMenuItem
                disabled={!current || current.kind === 'net'}
                onSelect={() => openTransactions(current, null)}
              >
                看整段期間的交易
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            {current?.hasChildren && (
              <ContextMenuItem onSelect={() => fold(current.id, 'toggle')}>
                {isOpen(current, toggled) ? '收合' : '展開'}
                {shortcut('za', '空白鍵')}
              </ContextMenuItem>
            )}
            <ContextMenuItem onSelect={() => foldAll(true)}>
              全部展開{shortcut('zR')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => foldAll(false)}>
              只看最上層{shortcut('zM')}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>

      <KeyHelp
        reading
        standard={standard}
        extra={reportStandard}
        open={help}
        onClose={() => setHelp(false)}
        keymap={keymap}
        groups={reportKeys}
      />

      <div className="flex h-8 shrink-0 items-center gap-3 font-mono text-sm">
        {mode === 'command' ? (
          <CommandLine
            value={command}
            onChange={setCommand}
            onKeyDown={feed.onTextKeyDown}
            commands={COMMANDS}
          />
        ) : note ? (
          <span
            role={note.tone === 'error' ? 'alert' : 'status'}
            className={cn(
              'truncate',
              note.tone === 'error'
                ? 'text-destructive'
                : 'text-muted-foreground',
            )}
          >
            {note.text}
          </span>
        ) : (
          <Hints
            text={
              standard
                ? '點一行換上面的圖 · 連點兩下看交易 · 右鍵更多動作'
                : 'hjkl 移動，圖跟著游標那一行 · gx 看交易 · za 展開 · gt 下一個報表 · / 篩選 · ? 快捷鍵'
            }
          />
        )}
        {standard && mode === 'normal' && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setHelp(true)}
            title="滑鼠和按鍵的用法"
            className="ml-auto inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 font-sans text-sm hover:bg-accent"
          >
            <KeyboardIcon className="size-4" />
            快捷鍵
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * The chart over the columns, of the line the cursor is on. What it says of
 * a period, the cursor's or the one under the mouse, is at the left over
 * the names, where it stays while the columns scroll.
 */
function ChartHead({
  name,
  chart,
  layout,
  periods,
  view,
  width,
  height,
  minorUnits,
  at,
  onPick,
}: {
  name: string
  chart: Chart
  layout: Layout
  periods: Array<ReportPeriod>
  view: ReportView
  width: number
  height: number
  minorUnits: number
  /** The period the cursor is on. */
  at: number | null
  onPick: (period: number) => void
}) {
  const [hover, setHover] = useState<number | null>(null)
  const slots = periods.map((p) => ({
    left: layout.lefts[p.from],
    width: layout.widths[p.from],
  }))
  const pinned = layout.widths[NAME]
  const over = hover !== null && hover < periods.length ? hover : null
  // On the name or a sum it is every period together; a balance is the last.
  const shown =
    over ?? at ?? (view.report === 'netWorth' ? periods.length - 1 : null)

  function periodAt(e: React.MouseEvent<HTMLElement>): number | null {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left
    const i = slots.findIndex((s) => x >= s.left && x < s.left + s.width)
    return i < 0 ? null : i
  }

  return (
    <div
      className="relative"
      style={{ height }}
      onMouseMove={(e) => setHover(periodAt(e))}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => {
        const i = periodAt(e)
        if (i !== null) onPick(i)
      }}
    >
      {[at, over].map(
        (i, n) =>
          i !== null && (
            <div
              key={n}
              aria-hidden
              className="absolute inset-y-0 bg-accent/50"
              style={slots[i]}
            />
          ),
      )}
      <div className="absolute inset-0">
        <ReportChart
          chart={chart}
          slots={slots}
          width={width}
          height={height}
          minorUnits={minorUnits}
          axis={pinned}
        />
      </div>
      <div
        className="sticky left-0 z-10 flex h-full border-r border-rule bg-card text-xs"
        style={{ width: pinned }}
        // Over the bars scrolled under it, which are not what it points at.
        onMouseMove={(e) => {
          e.stopPropagation()
          setHover(null)
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1 py-2 pl-2">
          <p className="truncate text-sm font-medium">{name}</p>
          <ChartReadout
            chart={chart}
            index={shown}
            period={shown === null ? null : periods[shown]}
            step={view.step}
            minorUnits={minorUnits}
          />
        </div>
        <div className="relative w-13 shrink-0">
          <ChartAxis
            chart={chart}
            height={height}
            minorUnits={minorUnits}
            className="right-1.5"
          />
        </div>
      </div>
    </div>
  )
}

/** A line: its name, which stays in view, its periods and its sums. */
const LineView = memo(function LineView({
  line: l,
  index,
  open,
  report,
  template,
  minorUnits,
  cursor,
}: {
  line: ReportLine
  index: number
  open: boolean
  report: ReportView['report']
  template: string
  minorUnits: number
  /** The column the cursor is on, when it is on this line. */
  cursor: number | null
}) {
  const active = cursor !== null
  const heading = l.kind !== 'line'
  const cell = (col: number) =>
    cn(
      'flex items-center justify-end px-2',
      cursor === col &&
        'outline-2 -outline-offset-2 outline-kraft/40 group-focus:outline-kraft',
    )
  // Red says something went under: the month's balance, or an envelope.
  const signed = l.kind === 'net' || l.budget !== null
  const amount = (value: number | null, red: boolean) =>
    value === null ? null : (
      <span
        className={cn(
          'amount text-sm',
          (value === 0 || l.shares) && 'text-muted-foreground',
          red && value < 0 && 'amount-negative',
        )}
      >
        {formatAmount(value, minorUnits)}
      </span>
    )

  return (
    <div
      role="row"
      data-line={index}
      className={cn(
        'grid border-b border-rule/60',
        active && 'bg-accent/50',
        l.kind === 'section' && !active && 'bg-muted/40',
        heading && 'font-medium',
      )}
      style={{ gridTemplateColumns: template, height: ROW_HEIGHT }}
    >
      <span />
      <span
        role="rowheader"
        data-col={0}
        title={l.path}
        className="sticky left-0 z-10 border-r border-rule bg-background"
      >
        <span
          className={cn(
            'flex h-full items-center gap-1 pr-2 text-sm',
            active && 'bg-accent/50',
            l.kind === 'section' && !active && 'bg-muted/40',
            cursor === 0 &&
              'outline-2 -outline-offset-2 outline-kraft/40 group-focus:outline-kraft',
          )}
          style={{ paddingLeft: 4 + l.depth * 14 }}
        >
          {l.hasChildren ? (
            <button
              type="button"
              tabIndex={-1}
              data-fold
              aria-label={open ? `收合${l.name}` : `展開${l.name}`}
              aria-expanded={open}
              onMouseDown={(e) => e.preventDefault()}
              className="flex size-5 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
            >
              {open ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
            </button>
          ) : (
            <span className="w-5 shrink-0" />
          )}
          <span
            className={cn(
              'truncate',
              l.kind === 'line' && l.ref === null && 'text-muted-foreground',
            )}
          >
            {l.name}
          </span>
        </span>
      </span>
      {l.amounts.map((_, i) => (
        <span key={i} role="gridcell" data-col={i + 1} className={cell(i + 1)}>
          {amount(cellAmount(l, i), signed)}
        </span>
      ))}
      {summaryColumns(report).map((c, i) => {
        const col = l.amounts.length + 1 + i
        const value = summaryValue(l, c.key)
        return (
          <span
            key={c.key}
            role="gridcell"
            data-col={col}
            className={cn(cell(col), i === 0 && 'border-l border-rule')}
          >
            {c.ratio
              ? value !== null && (
                  <span
                    className={cn(
                      'amount text-sm',
                      c.key === 'used' && value > 1
                        ? 'amount-negative'
                        : 'text-muted-foreground',
                    )}
                  >
                    {percent(value)}
                  </span>
                )
              : amount(value, signed && c.key !== 'spent')}
          </span>
        )
      })}
    </div>
  )
})
