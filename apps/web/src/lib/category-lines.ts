import { formatAmount } from './money.ts'
import { evalAmount } from './register.ts'
import type { BudgetLine } from './budget-month.ts'

// A category's settings as lines of the budget grid under the category's
// line (ADR-165), folded as the accounts page folds a loan's terms
// (ADR-110): its labels (ADR-164), its envelope's base amount (ADR-086),
// whether its subcategories share its budget (ADR-061) and whether it is
// archived. Two settings to a line, each its label then its value, as the
// loan's terms are laid out: what is ticked on one line, what is typed on
// the next (`settingLines`). Pure, tested.

export type CategorySettingKey = 'labels' | 'base' | 'pooled' | 'archived'

export interface CategorySetting {
  key: CategorySettingKey
  label: string
  /** Yes or no: ticked, switched with i, Enter or a click. */
  toggle: boolean
}

/**
 * The settings a line has, in order; none for headings, label lines and
 * system categories. Labels are for expense categories, a base for
 * envelopes, sharing for expense parents.
 */
export function categorySettings(line: BudgetLine): Array<CategorySetting> {
  const c = line.category
  if (!c || c.isSystem || line.kind === 'label') return []
  const expense = line.section === 'expense'
  return [
    ...(expense
      ? [{ key: 'labels' as const, label: '標籤', toggle: false }]
      : []),
    ...(line.kind === 'envelope'
      ? [{ key: 'base' as const, label: '每月基本額', toggle: false }]
      : []),
    ...(expense && line.hasChildren
      ? [{ key: 'pooled' as const, label: '子類別共用預算', toggle: true }]
      : []),
    { key: 'archived', label: '封存', toggle: true },
  ]
}

/**
 * The settings as the lines under the category show them, two to a line:
 * all on one when there are two or fewer, else what is ticked (shared,
 * archived) on the first and what is typed (labels, base) on the second.
 */
export function settingLines(line: BudgetLine): Array<Array<CategorySetting>> {
  const all = categorySettings(line)
  if (all.length <= 2) return all.length > 0 ? [all] : []
  return [all.filter((s) => s.toggle), all.filter((s) => !s.toggle)]
}

/** Where setting `key` sits in `lines`: its line and cell, or null. */
export function settingPlace(
  lines: Array<Array<CategorySetting>>,
  key: CategorySettingKey,
): { line: number; cell: number } | null {
  for (const [line, cells] of lines.entries()) {
    const cell = cells.findIndex((s) => s.key === key)
    if (cell >= 0) return { line, cell }
  }
  return null
}

/** Whether a line has settings to open under it. */
export function hasSettings(line: BudgetLine): boolean {
  return categorySettings(line).length > 0
}

/** Whether a yes-or-no setting is on. */
export function settingOn(line: BudgetLine, key: CategorySettingKey): boolean {
  const c = line.category
  if (!c) return false
  if (key === 'pooled') return c.pooled
  if (key === 'archived') return c.archived
  return false
}

/** What a base line shows: the amount, or '' for none. */
export function baseText(line: BudgetLine, minorUnits: number): string {
  const base = line.category?.budgetBase ?? 0
  return base > 0 ? formatAmount(base, minorUnits) : ''
}

/** The base typed: its amount (0 removes it), or why it is not one. */
export function parseBase(text: string, minorUnits: number): number | string {
  if (text.trim() === '') return 0
  const amount = evalAmount(text, minorUnits)
  if (amount === null) return `「${text}」不是金額`
  if (amount < 0) return '基本額不能是負的'
  return amount
}
