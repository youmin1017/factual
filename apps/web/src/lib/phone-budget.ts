/**
 * The budget on the phone (ADR-156, ADR-181): the month's expense lines as a
 * list of envelopes under their groups, each with what is left and a bar of
 * what was spent, an allocation typed on the number pad. Over the budget
 * page's own lines (`budget-month.ts`); pure, tested with node.
 */
import { available, envelopeState, offTarget } from './budget-month.ts'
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

/** What the list shows: every budget, or those that ask for something. */
export type BudgetShown = 'all' | 'overspent' | 'short'

/** The items of one kind, each still under its group. */
export function itemsShown(
  items: Array<PhoneBudgetItem>,
  shown: BudgetShown,
): Array<PhoneBudgetItem> {
  if (shown === 'all') return items
  const kept = items.filter(
    (i) => i.kind === 'group' || envelopeState(i.line) === shown,
  )
  // A group stays while one of the budgets kept is under it.
  return kept.filter((item, at) => {
    if (item.kind !== 'group') return true
    for (const next of kept.slice(at + 1)) {
      if (next.line.depth <= item.line.depth) return false
      if (next.kind === 'envelope') return true
    }
    return false
  })
}

/**
 * Money moved from one budget to another in the month, as `:move` does: its
 * allocation goes down by what the other's goes up.
 */
export function moveAllocations(
  from: BudgetLine,
  to: BudgetLine,
  amount: number,
): Array<{ categoryId: string; amount: number }> {
  return [
    { categoryId: from.id, amount: from.allocated - amount },
    { categoryId: to.id, amount: to.allocated + amount },
  ]
}

/**
 * What the budget behind each expense category has free (可動用): its own,
 * or for a subcategory sharing its parent's budget the parent's.
 */
export function leftByCategory(lines: Array<BudgetLine>): Map<string, number> {
  const out = new Map<string, number>()
  let shared: BudgetLine | null = null
  for (const line of lines) {
    if (line.kind === 'envelope') {
      shared = line
      out.set(line.id, available(line))
    } else if (line.kind === 'member' && shared) {
      out.set(line.id, available(shared))
    }
  }
  return out
}
