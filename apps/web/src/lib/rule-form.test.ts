// Run with: node --experimental-strip-types src/lib/rule-form.test.ts
import assert from 'node:assert/strict'
import {
  fieldEditText,
  fieldNumeric,
  fieldOptions,
  fieldPatch,
  fieldText,
  formFields,
  formText,
  ruleForm,
} from './rule-form.ts'
import type { FieldKey, RuleForm } from './rule-form.ts'

const today = '2026-11-23' // a Monday

function open(text: string, start = today): RuleForm {
  const f = ruleForm(text, start, today)
  if (!f) throw new Error(`${text} does not open`)
  return f
}

/** Types or picks values into fields, one after another, as the lines do. */
function set(form: RuleForm, ...edits: Array<[FieldKey, string]>): RuleForm {
  for (const [field, text] of edits) {
    const next = fieldPatch(form, field, text, today)
    if (typeof next === 'string') throw new Error(`${field} ${text}: ${next}`)
    form = next
  }
  return form
}

function refused(form: RuleForm, field: FieldKey, text: string): string {
  const next = fieldPatch(form, field, text, today)
  assert.equal(typeof next, 'string', `${field} ${text} should be refused`)
  return next as string
}

assert.equal(ruleForm('下個月', today, today), null)

// A monthly rule: its lines, what they show, and what editing starts from.
let f = open('每月 23 日')
assert.deepEqual(formFields(f), [
  'freq',
  'interval',
  'monthBy',
  'day',
  'end',
  'shift',
])
assert.equal(fieldText(f, 'freq'), '每月')
assert.equal(fieldText(f, 'interval'), '每 1 個月')
assert.equal(fieldText(f, 'day'), '23 日')
assert.equal(fieldEditText(f, 'day'), '23')
assert.equal(fieldEditText(f, 'freq'), '每月')
assert.equal(fieldNumeric('day'), 'number')
assert.equal(fieldNumeric('until'), 'date')
assert.equal(fieldNumeric('freq'), null)
assert.deepEqual(
  fieldOptions('freq')?.map((o) => o.label),
  ['每天', '每週', '每月', '每年'],
)
assert.equal(fieldOptions('day'), null)

// Typed numbers, kept in range.
assert.equal(formText(set(f, ['day', '5'])), '每月 5 日')
assert.equal(formText(set(f, ['day', '5 日'])), '每月 5 日')
assert.match(refused(f, 'day', '32'), /日是 1 到 31/)
assert.match(refused(f, 'day', ''), /日是 1 到 31/)
assert.equal(formText(set(f, ['interval', '3'], ['day', '5'])), '每季 5 日')
assert.equal(
  formText(set(f, ['interval', '2'], ['day', '5'])),
  '每 2 個月 5 日',
)

// The day off, the end.
f = open('每月 5 日')
assert.equal(
  formText(set(f, ['shift', '延到下一個工作日'])),
  '每月 5 日，遇假日延後',
)
assert.equal(
  formText(set(f, ['shift', '提前到上一個工作日'])),
  '每月 5 日，遇假日提前',
)
const until = set(f, ['end', '到某一天'])
// An end date starts a year from today; then it is typed.
assert.equal(until.until, '2027-11-23')
assert.deepEqual(formFields(until).slice(-3), ['end', 'until', 'shift'])
assert.equal(
  formText(set(until, ['until', '2027/6/30'])),
  '每月 5 日，到 2027/6/30',
)
assert.match(refused(until, 'until', '99/'), /看不懂這個日期/)
assert.equal(
  formText(set(f, ['end', '共幾次'], ['count', '12'])),
  '每月 5 日，共 12 次',
)
assert.match(refused(f, 'end', '明年'), /請從清單選/)

// Monthly by weekday and on the last day.
assert.equal(formText(set(f, ['monthBy', '最後一天'])), '每月最後一天')
assert.equal(
  formText(
    set(
      f,
      ['monthBy', '第幾個星期幾'],
      ['nth', '第 2 個'],
      ['weekday', '週五'],
    ),
  ),
  '每月第 2 個週五',
)
// 2026-11-23 is the fourth Monday.
assert.equal(formText(set(f, ['monthBy', '第幾個星期幾'])), '每月第 4 個週一')
assert.equal(
  formText(set(f, ['monthBy', '第幾個星期幾'], ['nth', '最後一個'])),
  '每月最後一個週一',
)

// Weekly: days typed or picked from the presets.
f = open('每週一')
assert.deepEqual(formFields(f), [
  'freq',
  'interval',
  'weekdays',
  'end',
  'shift',
])
assert.equal(fieldText(f, 'weekdays'), '週一')
assert.equal(fieldEditText(f, 'weekdays'), '一')
assert.equal(formText(set(f, ['weekdays', '一、三、五'])), '每週一、三、五')
assert.equal(formText(set(f, ['weekdays', '1 3 5'])), '每週一、三、五')
assert.equal(
  formText(set(f, ['weekdays', '週一到週五'])),
  '每週一、二、三、四、五',
)
assert.equal(formText(set(f, ['weekdays', '六、日'])), '每週六、日')
assert.match(refused(f, 'weekdays', '每天'), /寫星期幾/)
assert.equal(formText(set(f, ['weekdays', '星期天'])), '每週日')
assert.deepEqual(
  fieldOptions('weekdays')
    ?.slice(0, 3)
    .map((o) => [o.label, o.value]),
  [
    ['週一到週五', '一、二、三、四、五'],
    ['週末', '六、日'],
    ['週一', '一'],
  ],
)

// Changing how often keeps what fits: weekly from a monthly rule.
f = open('每月 23 日')
assert.equal(formText(set(f, ['freq', '每週'])), '每週一')
assert.equal(formText(set(f, ['freq', '每年'])), '每年 11/23')
assert.equal(formText(set(f, ['freq', '每天'])), '每天')
assert.match(refused(f, 'freq', '每季'), /請從清單選/)
// Yearly: a shorter month takes the day down.
f = open('每年 1/31')
assert.equal(formText(set(f, ['month', '2'])), '每年 2/29')
// The start fills in what a rule leaves open.
assert.equal(formText(open('每週', '2026-11-27')), '每週五')

console.log('rule-form: ok')
