import { useState } from 'react'
import { zhTW } from 'react-day-picker/locale'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { NumberPad } from '#/components/phone/number-pad'
import { rowClass } from '#/components/phone/page'
import { Button } from '#/components/ui/button'
import { Calendar } from '#/components/ui/calendar'
import { formatAmount } from '#/lib/money'
import {
  isExpression,
  padValue,
  pressPad,
  showExpression,
} from '#/lib/quick-entry'
import { isoDate } from '#/lib/register'
import { cn } from '#/lib/utils'
import type { PadKey } from '#/lib/quick-entry'

/** The sheets the phone's pages share (ADR-234): an amount, a date, a menu, a question. */

/**
 * An amount typed on the app's own pad. `onDone` gets the text typed (a sum
 * allowed), or a message back when it cannot be used.
 */
export function AmountSheet({
  open,
  onOpenChange,
  title,
  description,
  initial,
  minorUnits,
  operators = true,
  quick = [],
  unit,
  doneLabel = '完成',
  busy = false,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  /** The digits it starts from. */
  initial: string
  minorUnits: number
  /** Whether a sum can be typed; a percentage or a count is one number. */
  operators?: boolean
  /** Amounts a tap away. */
  quick?: Array<{ label: string; text: string }>
  /** After the number, when it is not money. */
  unit?: string
  doneLabel?: string
  busy?: boolean
  onDone: (text: string) => void | string | Promise<void | string>
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
    >
      {open && (
        <Pad
          initial={initial}
          minorUnits={minorUnits}
          operators={operators}
          quick={quick}
          unit={unit}
          doneLabel={doneLabel}
          busy={busy}
          onDone={async (text) => {
            const problem = await onDone(text)
            if (typeof problem !== 'string') onOpenChange(false)
            return problem
          }}
        />
      )}
    </BottomSheet>
  )
}

function Pad({
  initial,
  minorUnits,
  operators,
  quick,
  unit,
  doneLabel,
  busy,
  onDone,
}: {
  initial: string
  minorUnits: number
  operators: boolean
  quick: Array<{ label: string; text: string }>
  unit?: string
  doneLabel: string
  busy: boolean
  onDone: (text: string) => Promise<void | string>
}) {
  const [text, setText] = useState(initial)
  /** What it started from is replaced by the first digit typed. */
  const [fresh, setFresh] = useState(initial !== '')
  const [problem, setProblem] = useState('')
  const value = padValue(text, minorUnits)

  function press(key: PadKey) {
    const op = ['+', '-', '*', '/'].includes(key)
    if (op && !operators) return
    setProblem('')
    setText((t) =>
      pressPad(fresh && !op && key !== 'back' ? '' : t, key, minorUnits),
    )
    setFresh(false)
  }

  async function done(t: string) {
    const said = await onDone(t)
    if (typeof said === 'string') setProblem(said)
  }

  return (
    <>
      <PadAmount
        text={text}
        shown={
          value === null
            ? null
            : unit
              ? `${showExpression(text)} ${unit}`
              : formatAmount(value, minorUnits)
        }
        selected={fresh}
        problem={problem}
        className="px-4 pb-2"
      />
      {quick.length > 0 && (
        <div className="no-scrollbar flex gap-2 overflow-x-auto px-4 pb-3">
          {quick.map((q) => (
            <Button
              key={q.label}
              variant="outline"
              className="h-9 rounded-full bg-transparent"
              disabled={busy}
              onClick={() => void done(q.text)}
            >
              {q.label}
            </Button>
          ))}
        </div>
      )}
      <NumberPad
        minorUnits={minorUnits}
        operators={operators}
        onKey={press}
        className="border-t border-rule"
      />
      <div className="px-4 pt-3 pb-3">
        <Button
          className="h-12 w-full text-base"
          disabled={busy}
          onClick={() => void done(text)}
        >
          {busy ? '儲存中…' : doneLabel}
        </Button>
      </div>
    </>
  )
}

/** The amount being typed, large, and the sum it comes from above it. */
export function PadAmount({
  text,
  shown,
  selected = false,
  problem,
  className,
  amountClassName,
}: {
  text: string
  shown: string | null
  /** The next digit replaces it. */
  selected?: boolean
  problem?: string
  className?: string
  amountClassName?: string
}) {
  return (
    <div className={cn('text-right', className)}>
      <div className="h-5 truncate font-mono text-sm text-muted-foreground">
        {isExpression(text) && showExpression(text)}
      </div>
      <div
        aria-live="polite"
        className={cn(
          'amount truncate text-4xl leading-tight',
          shown === null && 'text-muted-foreground/50',
          amountClassName,
        )}
      >
        <span className={cn(selected && 'rounded bg-kraft/25 px-1')}>
          {shown ?? '0'}
        </span>
      </div>
      <div
        className="min-h-5 truncate text-sm text-destructive"
        role={problem ? 'alert' : undefined}
      >
        {problem}
      </div>
    </div>
  )
}

/** A date from a calendar (ADR-100), the days people mean most a tap away. */
export function DateSheet({
  open,
  onOpenChange,
  title = '日期',
  value,
  today,
  quick,
  clearLabel,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title?: string
  /** ISO; empty when none is picked yet. */
  value: string
  today: string
  /** 今天, 昨天 and 前天 unless said. */
  quick?: Array<{ label: string; date: string }>
  /** Offers no date at all. */
  clearLabel?: string
  onPick: (date: string) => void
}) {
  const day = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number)
    return new Date(y, m - 1, d)
  }
  const back = (n: number) => {
    const t = day(today)
    return isoDate(new Date(t.getFullYear(), t.getMonth(), t.getDate() - n))
  }
  const days = quick ?? [
    { label: '今天', date: today },
    { label: '昨天', date: back(1) },
    { label: '前天', date: back(2) },
  ]
  const selected = value ? day(value) : undefined
  function pick(date: string) {
    onPick(date)
    onOpenChange(false)
  }
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title={title}>
      <div className="flex flex-col items-center gap-3 pb-4">
        <div className="flex w-full gap-2 px-4">
          {days.map((r) => (
            <Button
              key={r.label}
              variant={r.date === value ? 'default' : 'outline'}
              className="h-10 flex-1"
              onClick={() => pick(r.date)}
            >
              {r.label}
            </Button>
          ))}
          {clearLabel && (
            <Button
              variant={value ? 'outline' : 'default'}
              className="h-10 flex-1"
              onClick={() => pick('')}
            >
              {clearLabel}
            </Button>
          )}
        </div>
        <Calendar
          mode="single"
          locale={zhTW}
          weekStartsOn={0}
          captionLayout="dropdown"
          startMonth={new Date(day(today).getFullYear() - 50, 0)}
          endMonth={new Date(day(today).getFullYear() + 50, 11)}
          formatters={{ formatMonthDropdown: (d) => `${d.getMonth() + 1}月` }}
          selected={selected}
          defaultMonth={selected ?? day(today)}
          onSelect={(date) => {
            if (date) pick(isoDate(date))
          }}
          className="bg-transparent [--cell-size:--spacing(11)]"
        />
      </div>
    </BottomSheet>
  )
}

export interface MenuItem {
  key: string
  label: React.ReactNode
  icon?: React.ReactNode
  /** What it does, in smaller text. */
  detail?: React.ReactNode
  destructive?: boolean
  disabled?: boolean
  onSelect: () => void
}

/** What can be done with something, one to a line. */
export function MenuSheet({
  open,
  onOpenChange,
  title,
  description,
  items,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  items: Array<MenuItem>
  /** Shown above the choices. */
  children?: React.ReactNode
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
    >
      {children}
      <ul className="border-t border-rule pb-2">
        {items.map((item) => (
          <li key={item.key}>
            <button
              type="button"
              disabled={item.disabled}
              className={cn(rowClass, item.destructive && 'text-destructive')}
              onClick={() => {
                onOpenChange(false)
                item.onSelect()
              }}
            >
              {item.icon && (
                <span
                  className={cn(
                    'shrink-0 [&>svg]:size-5',
                    !item.destructive && 'text-muted-foreground',
                  )}
                >
                  {item.icon}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block">{item.label}</span>
                {item.detail && (
                  <span className="block text-xs leading-snug text-muted-foreground">
                    {item.detail}
                  </span>
                )}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </BottomSheet>
  )
}

/** Asks before something that cannot be taken back. */
export function ConfirmSheet({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  busy = false,
  destructive = true,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  /** What happens then. */
  children: React.ReactNode
  confirmLabel: React.ReactNode
  busy?: boolean
  destructive?: boolean
  onConfirm: () => void
}) {
  return (
    <BottomSheet open={open} onOpenChange={onOpenChange} title={title}>
      <div className="space-y-4 px-4 pb-4">
        <div className="text-sm leading-relaxed text-muted-foreground">
          {children}
        </div>
        <div className="flex gap-3">
          <Button
            variant="outline"
            className="h-12 flex-1 text-base"
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            className="h-12 flex-1 text-base"
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </BottomSheet>
  )
}

/** A text of one line, typed with the keyboard. */
export function TextSheet({
  open,
  onOpenChange,
  title,
  description,
  initial,
  placeholder,
  maxLength,
  doneLabel = '完成',
  busy = false,
  type = 'text',
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  initial: string
  placeholder?: string
  maxLength?: number
  doneLabel?: string
  busy?: boolean
  type?: 'text' | 'url' | 'email'
  /** A message back when the text cannot be used. */
  onDone: (text: string) => void | string | Promise<void | string>
}) {
  return (
    <BottomSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      focus
    >
      {open && (
        <TextForm
          label={typeof title === 'string' ? title : (placeholder ?? '')}
          initial={initial}
          placeholder={placeholder}
          maxLength={maxLength}
          doneLabel={doneLabel}
          busy={busy}
          type={type}
          onDone={async (text) => {
            const problem = await onDone(text)
            if (typeof problem !== 'string') onOpenChange(false)
            return problem
          }}
        />
      )}
    </BottomSheet>
  )
}

function TextForm({
  label,
  initial,
  placeholder,
  maxLength,
  doneLabel,
  busy,
  type,
  onDone,
}: {
  label: string
  initial: string
  placeholder?: string
  maxLength?: number
  doneLabel: string
  busy: boolean
  type: 'text' | 'url' | 'email'
  onDone: (text: string) => Promise<void | string>
}) {
  const [text, setText] = useState(initial)
  const [problem, setProblem] = useState('')
  return (
    <form
      className="space-y-3 px-4 pt-1 pb-4"
      onSubmit={(e) => {
        e.preventDefault()
        void onDone(text.trim()).then((said) => {
          if (typeof said === 'string') setProblem(said)
        })
      }}
    >
      <input
        aria-label={label}
        type={type}
        value={text}
        maxLength={maxLength}
        placeholder={placeholder}
        enterKeyHint="done"
        autoComplete="off"
        autoCapitalize={type === 'text' ? undefined : 'none'}
        onChange={(e) => {
          setText(e.target.value)
          setProblem('')
        }}
        className="h-12 w-full rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring"
      />
      {problem && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <Button type="submit" className="h-12 w-full text-base" disabled={busy}>
        {busy ? '儲存中…' : doneLabel}
      </Button>
    </form>
  )
}
