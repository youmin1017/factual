/**
 * A schedule's rule as fields (ADR-084, ADR-157): how often, which day, how
 * it ends, what happens on a day off. The schedules grid shows them as lines
 * under the schedule's line (ADR-110), one field to a line, each typed or
 * picked from the completion list like any cell (ADR-107), and writes the
 * rule back as `describeRule` shows it. Pure, tested with plain node.
 */
import { parseDate } from './register.ts'
import {
  addDays,
  describeRule,
  isoWeekday,
  maxMonthDays,
  parseRule,
  readRRule,
} from './schedule-rule.ts'
import type { Option } from './form.ts'
import type { Freq, HolidayShift, Rule } from './schedule-rule.ts'

export type MonthBy = 'day' | 'last' | 'weekday'
export type RuleEnd = 'never' | 'until' | 'count'

export interface RuleForm {
  freq: Freq
  interval: number
  /** Weekly: the days, Monday 0 to Sunday 6, at least one. */
  weekdays: Array<number>
  /** Monthly: on a day, on the last day, or on the nth weekday. */
  monthBy: MonthBy
  /** Monthly and yearly: the day of the month. */
  day: number
  /** Monthly by weekday: 1 to 5, or -1 for the last. */
  nth: number
  weekday: number
  /** Yearly: 1 to 12. */
  month: number
  end: RuleEnd
  /** ISO; used when `end` is `until`. */
  until: string
  count: number
  shift: HolidayShift
}

export type FieldKey =
  | 'freq'
  | 'interval'
  | 'weekdays'
  | 'monthBy'
  | 'day'
  | 'nth'
  | 'weekday'
  | 'month'
  | 'end'
  | 'until'
  | 'count'
  | 'shift'

const dayNames = '一二三四五六日'

interface Choice<T> {
  value: T
  label: string
}

const freqs: Array<Choice<Freq>> = [
  { value: 'DAILY', label: '每天' },
  { value: 'WEEKLY', label: '每週' },
  { value: 'MONTHLY', label: '每月' },
  { value: 'YEARLY', label: '每年' },
]
const monthBys: Array<Choice<MonthBy>> = [
  { value: 'day', label: '某一天' },
  { value: 'last', label: '最後一天' },
  { value: 'weekday', label: '第幾個星期幾' },
]
const nths: Array<Choice<number>> = [
  ...[1, 2, 3, 4, 5].map((n) => ({ value: n, label: `第 ${n} 個` })),
  { value: -1, label: '最後一個' },
]
const weekdayChoices: Array<Choice<number>> = [...dayNames].map((c, i) => ({
  value: i,
  label: `週${c}`,
}))
const ends: Array<Choice<RuleEnd>> = [
  { value: 'never', label: '不結束' },
  { value: 'until', label: '到某一天' },
  { value: 'count', label: '共幾次' },
]
const shifts: Array<Choice<HolidayShift>> = [
  { value: 'noShift', label: '照原日期' },
  { value: 'nextWorkday', label: '延到下一個工作日' },
  { value: 'prevWorkday', label: '提前到上一個工作日' },
]

const unit: Record<Freq, string> = {
  DAILY: '天',
  WEEKLY: '週',
  MONTHLY: '個月',
  YEARLY: '年',
}

export const fieldLabels: Record<FieldKey, string> = {
  freq: '頻率',
  interval: '間隔',
  weekdays: '星期',
  monthBy: '哪一天',
  day: '日',
  nth: '第幾個',
  weekday: '星期',
  month: '月',
  end: '結束',
  until: '到',
  count: '次數',
  shift: '遇假日',
}

/** The fields the form shows, in order, for what it is set to. */
export function formFields(form: RuleForm): Array<FieldKey> {
  const fields: Array<FieldKey> = ['freq', 'interval']
  if (form.freq === 'WEEKLY') fields.push('weekdays')
  if (form.freq === 'MONTHLY') {
    fields.push('monthBy')
    if (form.monthBy === 'day') fields.push('day')
    if (form.monthBy === 'weekday') fields.push('nth', 'weekday')
  }
  if (form.freq === 'YEARLY') fields.push('month', 'day')
  fields.push('end')
  if (form.end === 'until') fields.push('until')
  if (form.end === 'count') fields.push('count')
  fields.push('shift')
  return fields
}

/** A rule as the form edits it; what the rule leaves open comes from `start`. */
export function formFromRule(
  rule: Rule,
  shift: HolidayShift,
  start: string,
): RuleForm {
  const [, m, d] = start.split('-').map(Number)
  const wd = isoWeekday(start)
  const form: RuleForm = {
    freq: rule.freq,
    interval: rule.interval,
    weekdays: rule.byDay.filter((b) => b.n === 0).map((b) => b.day),
    monthBy: 'day',
    day: d,
    nth: Math.min(Math.floor((d - 1) / 7) + 1, 5),
    weekday: wd,
    month: m,
    end: rule.count ? 'count' : rule.until ? 'until' : 'never',
    until: rule.until ?? '',
    count: rule.count ?? 12,
    shift,
  }
  if (form.weekdays.length === 0) form.weekdays = [wd]
  const day = rule.byMonthDay.at(0)
  const by = rule.byDay.at(0)
  if (rule.freq === 'MONTHLY') {
    if (day === -1) form.monthBy = 'last'
    else if (day !== undefined) form.day = day
    else if (by) {
      form.monthBy = 'weekday'
      form.nth = by.n || 1
      form.weekday = by.day
    }
  }
  if (rule.freq === 'YEARLY') {
    form.month = rule.byMonth.at(0) ?? m
    form.day = day !== undefined && day > 0 ? day : d
  }
  return form
}

export function ruleOfForm(form: RuleForm): Rule {
  const rule: Rule = {
    freq: form.freq,
    interval: form.interval,
    byDay: [],
    byMonthDay: [],
    byMonth: [],
    count: form.end === 'count' ? form.count : null,
    until: form.end === 'until' && form.until ? form.until : null,
  }
  switch (form.freq) {
    case 'WEEKLY':
      rule.byDay = [...form.weekdays]
        .sort((a, b) => a - b)
        .map((day) => ({ n: 0, day }))
      break
    case 'MONTHLY':
      if (form.monthBy === 'day') rule.byMonthDay = [Math.min(form.day, 31)]
      if (form.monthBy === 'last') rule.byMonthDay = [-1]
      if (form.monthBy === 'weekday')
        rule.byDay = [{ n: form.nth, day: form.weekday }]
      break
    case 'YEARLY':
      rule.byMonth = [form.month]
      rule.byMonthDay = [Math.min(form.day, maxMonthDays(form.month))]
      break
  }
  return rule
}

/** The rule the form gives, as rules are shown. */
export function formText(form: RuleForm): string {
  return describeRule(ruleOfForm(form), form.shift)
}

// ---------- what each field shows

function labelOf<T>(choices: Array<Choice<T>>, value: T): string {
  return choices.find((c) => c.value === value)?.label ?? ''
}

function slashDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return `${y}/${m}/${d}`
}

/** The editable text of a number or date field. */
function valueText(form: RuleForm, field: FieldKey): string {
  switch (field) {
    case 'interval':
      return String(form.interval)
    case 'day':
      return String(form.day)
    case 'month':
      return String(form.month)
    case 'count':
      return String(form.count)
    case 'until':
      return form.until ? slashDate(form.until) : ''
    default:
      return ''
  }
}

/**
 * The fields of a rule written as `text` (a rule already written); null
 * when the text is not a rule. `start` fills in what the rule leaves open
 * (the weekday of `每週`).
 */
export function ruleForm(
  text: string,
  start: string,
  today: string,
): RuleForm | null {
  const parsed = parseRule(text)
  if ('error' in parsed) return null
  const rule = readRRule(parsed.rule)
  if (!rule) return null
  return formFromRule(rule, parsed.shift, start || today)
}

/** A field's value as its line shows it: `每 2 個月`, `週一、週三`. */
export function fieldText(form: RuleForm, field: FieldKey): string {
  switch (field) {
    case 'freq':
      return labelOf(freqs, form.freq)
    case 'interval':
      return `每 ${form.interval} ${unit[form.freq]}`
    case 'weekdays':
      return form.weekdays.map((d) => `週${dayNames[d]}`).join('、')
    case 'monthBy':
      return labelOf(monthBys, form.monthBy)
    case 'day':
      return `${form.day} 日`
    case 'nth':
      return labelOf(nths, form.nth)
    case 'weekday':
      return labelOf(weekdayChoices, form.weekday)
    case 'month':
      return `${form.month} 月`
    case 'end':
      return labelOf(ends, form.end)
    case 'until':
      return form.until ? slashDate(form.until) : ''
    case 'count':
      return `${form.count} 次`
    case 'shift':
      return labelOf(shifts, form.shift)
  }
}

/** What editing a field starts from: the number or date alone, a choice's label. */
export function fieldEditText(form: RuleForm, field: FieldKey): string {
  const typed = valueText(form, field)
  if (typed || field === 'until') return typed
  return field === 'weekdays'
    ? form.weekdays.map((d) => dayNames[d]).join('、')
    : fieldText(form, field)
}

/** How a field is typed: a number, a date (with its calendar), or text. */
export function fieldNumeric(field: FieldKey): 'number' | 'date' | null {
  if (field === 'until') return 'date'
  return ['interval', 'day', 'month', 'count'].includes(field) ? 'number' : null
}

const weekdayPresets: Array<Option> = [
  { value: '一、二、三、四、五', label: '週一到週五' },
  { value: '六、日', label: '週末' },
  ...[...dayNames].map((c) => ({ value: c, label: `週${c}` })),
]

/** A field's choices, picked from the completion list; null for typed values. */
export function fieldOptions(field: FieldKey): Array<Option> | null {
  const of = <T>(choices: Array<Choice<T>>) =>
    choices.map((c) => ({ value: c.label, label: c.label }))
  switch (field) {
    case 'freq':
      return of(freqs)
    case 'weekdays':
      return weekdayPresets
    case 'monthBy':
      return of(monthBys)
    case 'nth':
      return of(nths)
    case 'weekday':
      return of(weekdayChoices)
    case 'end':
      return of(ends)
    case 'shift':
      return of(shifts)
    default:
      return null
  }
}

const numberRange: Partial<
  Record<FieldKey, (f: RuleForm) => [number, number]>
> = {
  interval: () => [1, 99],
  day: (f) => [1, f.freq === 'YEARLY' ? maxMonthDays(f.month) : 31],
  month: () => [1, 12],
  count: () => [1, 999],
}

/** The days written as `一、三、五`, `1 3 5` or `週一到週五`; null when none. */
function readWeekdays(written: string): Array<number> | null {
  // 天 is Sunday only as 週天 or 星期天, never in 每天.
  const text = written.replace(/(週|星期)天/g, '$1日')
  const days = new Set<number>()
  const range =
    /([一二三四五六日])\s*(?:到|-|~|～)\s*(?:週|星期)?([一二三四五六日])/.exec(
      text,
    )
  if (range) {
    const [a, b] = [dayNames.indexOf(range[1]), dayNames.indexOf(range[2])]
    for (let d = a; d <= b; d++) days.add(d)
  }
  for (const c of text) {
    if (dayNames.includes(c)) days.add(dayNames.indexOf(c))
    if (/[1-7]/.test(c)) days.add(Number(c) - 1)
  }
  return days.size > 0 ? [...days].sort((x, y) => x - y) : null
}

/**
 * The fields with one typed or picked, or why it cannot be; a field that
 * is no longer shown afterwards is simply not used (`formFields`).
 */
export function fieldPatch(
  form: RuleForm,
  field: FieldKey,
  text: string,
  today: string,
): RuleForm | string {
  const value = text.trim()
  const pick = <T>(choices: Array<Choice<T>>): T | null =>
    choices.find((c) => c.label === value)?.value ?? null
  const range = numberRange[field]?.(form)
  if (range) {
    const n = Number(value.replace(/[^\d]/g, ''))
    if (
      !/\d/.test(value) ||
      !Number.isInteger(n) ||
      n < range[0] ||
      n > range[1]
    )
      return `${fieldLabels[field]}是 ${range[0]} 到 ${range[1]}`
    const next = { ...form, [field]: n }
    // A shorter month takes the day down with it.
    if (field === 'month') next.day = Math.min(next.day, maxMonthDays(n))
    return next
  }
  switch (field) {
    case 'freq': {
      const freq = pick(freqs)
      return freq ? { ...form, freq } : '請從清單選：每天、每週、每月、每年'
    }
    case 'weekdays': {
      const weekdays = readWeekdays(value)
      return weekdays ? { ...form, weekdays } : '寫星期幾，例如：一、三、五'
    }
    case 'monthBy': {
      const monthBy = pick(monthBys)
      return monthBy ? { ...form, monthBy } : '請從清單選'
    }
    case 'nth': {
      const nth = pick(nths)
      return nth === null ? '請從清單選' : { ...form, nth }
    }
    case 'weekday': {
      const weekday = pick(weekdayChoices)
      return weekday === null ? '請從清單選' : { ...form, weekday }
    }
    case 'end': {
      const end = pick(ends)
      if (!end) return '請從清單選：不結束、到某一天、共幾次'
      // An end date to start from: a year after today.
      const until =
        end === 'until' && !form.until ? addDays(today, 365) : form.until
      return { ...form, end, until }
    }
    case 'until': {
      const [y, m, d] = today.split('-').map(Number)
      const date = parseDate(value, new Date(y, m - 1, d))
      return date
        ? { ...form, until: date }
        : '看不懂這個日期：可以輸入 12/31、2027/6/30 或 +90'
    }
    case 'shift': {
      const shift = pick(shifts)
      return shift ? { ...form, shift } : '請從清單選'
    }
    default:
      return form
  }
}
