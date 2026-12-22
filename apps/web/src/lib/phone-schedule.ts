/**
 * What the phone's schedule form asks (ADR-234) over the schedules page's
 * lines (`schedules.ts`): spending, income or a transfer, where the grid has
 * an amount column for each direction and an `@account`. Pure, tested with
 * plain node (`phone-schedule.test.ts`).
 */
import { lineCategoryMode } from './register.ts'
import { ruleForm } from './rule-form.ts'
import { addDays, nextOccurrences } from './schedule-rule.ts'
import { ruleText, schedulePatch } from './schedules.ts'
import type { Context } from './register.ts'
import type { RuleForm } from './rule-form.ts'
import type { Occurrence } from './schedule-rule.ts'
import type { ScheduleRow } from './schedules.ts'

export type ScheduleKind = 'out' | 'in' | 'transfer'

export function kindOf(row: ScheduleRow): ScheduleKind {
  if (row.transferTo) return 'transfer'
  return row.amount > 0 ? 'in' : 'out'
}

/**
 * A transfer as the account that pays writes it: the form asks 從 and 到,
 * so one written from the account that receives is turned round. The same
 * money moves on the same days.
 */
export function fromPayer(row: ScheduleRow): ScheduleRow {
  if (!row.transferTo || row.amount <= 0) return row
  return {
    ...row,
    accountId: row.transferTo,
    transferTo: row.accountId,
    amount: -row.amount,
  }
}

/** The line with its amount the way `kind` moves it, and a category that fits. */
export function asKind(
  row: ScheduleRow,
  kind: ScheduleKind,
  ctx: Context,
): ScheduleRow {
  const amount = Math.abs(row.amount)
  const transferTo = kind === 'transfer' ? row.transferTo : null
  const category = row.categoryId ? ctx.categories.get(row.categoryId) : null
  const fits =
    kind === 'transfer' ||
    category?.kind === (kind === 'in' ? 'income' : 'expense')
  return {
    ...row,
    amount: kind === 'in' ? amount : amount === 0 ? 0 : -amount,
    transferTo,
    payee: kind === 'transfer' ? '' : row.payee,
    categoryId:
      fits && lineCategoryMode(row.accountId, transferTo, ctx) !== 'none'
        ? row.categoryId
        : null,
  }
}

/** The rule a new schedule starts with: monthly on today's day, as the grid's. */
export function startingRule(today: string): string {
  const day = Number(today.slice(8, 10))
  return day > 28 ? '每月最後一天' : `每月 ${day} 日`
}

/** The fields of the line's rule. */
export function ruleFormOf(row: ScheduleRow, today: string): RuleForm {
  const form =
    (row.rule ? ruleForm(ruleText(row), row.start, today) : null) ??
    ruleForm(startingRule(today), row.start, today)
  if (!form) throw new Error('a monthly rule does not read back')
  return form
}

/** The line with a rule written as rules are shown, or why not. */
export function withRule(
  row: ScheduleRow,
  text: string,
  ctx: Context,
  today: string,
): ScheduleRow | string {
  const patch = schedulePatch(row, 'rule', text, ctx, today)
  return typeof patch === 'string' ? patch : { ...row, ...patch }
}

/** The weekdays with one turned on or off, as the 星期 field is typed; at least one stays. */
export function toggledWeekdays(form: RuleForm, day: number): string {
  const days = form.weekdays.includes(day)
    ? form.weekdays.filter((d) => d !== day)
    : [...form.weekdays, day]
  return (days.length > 0 ? days : form.weekdays)
    .toSorted((a, b) => a - b)
    .map((d) => '一二三四五六日'[d])
    .join('、')
}

/** The next `count` occurrences from today, or from its start when later. */
export function comingOf(
  row: ScheduleRow,
  today: string,
  count: number,
  off?: (iso: string) => boolean,
): Array<Occurrence> {
  if (!row.rule || !row.start) return []
  const from = row.start > today ? row.start : today
  return nextOccurrences(row.rule, row.start, row.shift, from, count, off)
}

/** How many occurrences a new schedule posts as soon as it is saved. */
export function dueAtOnce(
  row: ScheduleRow,
  today: string,
  off?: (iso: string) => boolean,
): number {
  if (row.base || row.paused || !row.rule || !row.start || row.start > today)
    return 0
  let due = 0
  let from = row.start
  // A daily rule from years ago is counted in steps.
  for (;;) {
    const some = nextOccurrences(row.rule, row.start, row.shift, from, 60, off)
    const past = some.filter((o) => o.date <= today)
    due += past.length
    const last = some.at(-1)
    if (past.length < 60 || !last) return due
    from = addDays(last.nominal, 1)
  }
}
