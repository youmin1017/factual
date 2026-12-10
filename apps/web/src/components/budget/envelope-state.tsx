import { Amount } from '#/components/amount'
import {
  available,
  envelopeState,
  envelopeStateLabels,
} from '#/lib/budget-month'
import { formatAmount } from '#/lib/money'
import type { BudgetLine, EnvelopeState } from '#/lib/budget-month'

/**
 * Each state's colour, as text: red for 超支, kraft (the envelope) for one
 * that needs money, jade for money left, ink for one used up exactly,
 * muted for one never touched.
 */
const stateTone: Record<EnvelopeState, string> = {
  overspent: 'text-destructive',
  short: 'text-kraft-ink',
  funded: 'text-positive',
  spent: 'text-foreground',
  empty: 'text-muted-foreground',
}

/** Why an envelope is in its state, for the chip's tooltip. */
function reason(line: BudgetLine, state: EnvelopeState, mu: number) {
  if (state === 'empty') return undefined
  if (state !== 'short') return envelopeStateLabels[state]
  const t = line.target
  return t && line.allocated < t.total
    ? `不足：目標 ${formatAmount(t.total, mu)}，還差 ${formatAmount(t.total - line.allocated, mu)}`
    : `不足：排程和目標要保留的比餘額多 ${formatAmount(-available(line), mu)}`
}

/**
 * An envelope's 餘額 in the colour of its state (`envelopeState`), so the
 * column tells overspent, short, used up and funded envelopes apart.
 */
export function EnvelopeBalance({
  line,
  minorUnits,
}: {
  line: BudgetLine
  minorUnits: number
}) {
  const state = envelopeState(line)
  return (
    <span title={reason(line, state, minorUnits)}>
      <Amount
        value={line.balance}
        minorUnits={minorUnits}
        className={stateTone[state]}
      />
    </span>
  )
}

/**
 * How many envelopes of a month are in each state, each word in its
 * colour: the key to the 餘額 column and what needs doing at a glance.
 */
export function StateTally({
  counts,
  month,
}: {
  counts: Record<EnvelopeState, number>
  /** The month counted (`本月`, `2027 年 1 月`). */
  month: string
}) {
  const states = Object.keys(envelopeStateLabels) as Array<
    Exclude<EnvelopeState, 'empty'>
  >
  return (
    <p className="flex flex-wrap items-center gap-x-3">
      <span>{month}的預算</span>
      {states.map((s) => (
        <span
          key={s}
          className={counts[s] > 0 ? stateTone[s] : 'text-muted-foreground/60'}
        >
          {envelopeStateLabels[s]} <span className="amount">{counts[s]}</span>
        </span>
      ))}
    </p>
  )
}
