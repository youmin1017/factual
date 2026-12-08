/**
 * The budget on the phone (ADR-156, ADR-181): the month's expense lines as a
 * list of envelopes under their groups, each with what is left and a bar of
 * what was spent, an allocation typed on the number pad. Over the budget
 * page's own lines (`budget-month.ts`); pure, tested with node.
 */
import { available, offTarget } from './budget-month.ts'
import type { BudgetLine } from './budget-month.ts'

export interface PhoneBudgetItem {
  line: BudgetLine
  /** A group's heading (its envelopes follow), or an envelope to tap. */
  kind: 'group' | 'envelope'
  /** 可動用: what is free to spend (ADR-095). */
  left: number
  /** How much of what it had was spent, 0 to 1; 1 when overspent. */
  spent: number
  overspent: boolean
  /** Its allocation is not what its target asks. */
  offTarget: boolean
}

/**
 * The expense section's groups and envelopes, in the page's order. Members
 * of a pooled envelope are left out: their spending is the envelope's.
 */
export function phoneBudgetItems(
  lines: Array<BudgetLine>,
): Array<PhoneBudgetItem> {
  const out: Array<PhoneBudgetItem> = []
  for (const line of lines) {
    if (line.section !== 'expense') continue
    if (line.kind !== 'group' && line.kind !== 'envelope') continue
    const had = line.carried + line.allocated
    const used = -line.activity
    const left = line.kind === 'envelope' ? available(line) : line.balance
    out.push({
      line,
      kind: line.kind,
      left,
      // Overspent, this month or carried from before: a full bar.
      spent:
        line.balance < 0
          ? 1
          : used <= 0
            ? 0
            : had <= 0
              ? 1
              : Math.min(1, used / had),
      overspent: line.balance < 0,
      offTarget: offTarget(line),
    })
  }
  return out
}

/**
 * The allocation that leaves nothing overspent: what brings the balance
 * back to 0; null when it is not overspent.
 */
export function coverAllocation(line: BudgetLine): number | null {
  return line.balance < 0 ? line.allocated - line.balance : null
}
