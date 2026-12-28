import assert from 'node:assert/strict'
import {
  isNotificationChanged,
  notificationBatches,
  notificationCellText,
  notificationLines,
  notificationLink,
  notificationName,
  phoneFacts,
  recordHint,
  stepOf,
  stepped,
  toggleDismissed,
  unlinkNotifications,
  wantsOf,
} from './phone-notifications.ts'
import { PHONE_STATES, parseQuery, phoneMatcher } from './query.ts'
import type {
  NotificationLine,
  PhoneNotification,
} from './phone-notifications.ts'

const base = {
  app: '台新銀行',
  title: '消費通知',
  text: '您的信用卡\n消費 NT$350\n全聯',
  // On the clock of whoever runs this.
  receivedAt: new Date(2026, 11, 28, 14, 5).toISOString(),
  times: 1,
  transactionId: null,
  budgetId: null,
  transaction: null,
}
const waiting: PhoneNotification = { ...base, id: 'w', status: 'waiting' }
const dismissed: PhoneNotification = {
  ...base,
  id: 'd',
  title: '優惠',
  text: '刷卡抽獎',
  status: 'dismissed',
}
const recorded: PhoneNotification = {
  ...base,
  id: 'r',
  app: 'Google 錢包',
  title: '',
  status: 'recorded',
  transactionId: 't',
  budgetId: 'b',
  transaction: {
    date: '2026-12-27',
    payee: '全聯 福利中心',
    accountId: 'card',
    amount: -35000,
  },
}
const items = [waiting, dismissed, recorded]
const budgets = new Map([['b', { name: '家用', minorUnits: 2 }]])
const lines = notificationLines(items)
const [w, d, r] = lines
const changed = (x: Array<NotificationLine> | string) => {
  assert.ok(typeof x !== 'string', String(x))
  return x.map((l) => [l.id, l.status])
}

// ---------- cells

assert.equal(notificationCellText(w, 'received', budgets), '12/28 14:05')
assert.equal(
  notificationCellText(w, 'text', budgets),
  '您的信用卡 消費 NT$350 全聯',
  'on one line',
)
assert.equal(notificationCellText(w, 'record', budgets), '待記帳')
assert.equal(notificationCellText(d, 'record', budgets), '已刪除')
assert.match(notificationCellText(r, 'record', budgets), /^全聯 福利中心 .350/)
assert.match(recordHint(r, budgets), /「家用」12\/27/)
assert.equal(notificationName(waiting), '消費通知')
assert.equal(notificationName(recorded), 'Google 錢包')

// Recorded in a budget the user left: it says so, and leads nowhere.
{
  const gone = { ...recorded, budgetId: null, transaction: null }
  const [l] = notificationLines([gone])
  assert.equal(notificationCellText(l, 'record', budgets), '已記帳')
  assert.equal(notificationLink(gone), null)
}
assert.deepEqual(notificationLink(recorded), {
  budgetId: 'b',
  accountId: 'card',
  q: 'date:2026-12-27 payee:"全聯 福利中心"',
})
assert.equal(notificationLink(waiting), null)

// ---------- dd and :unlink

assert.deepEqual(changed(toggleDismissed([w])), [['w', 'dismissed']])
assert.deepEqual(changed(toggleDismissed([d])), [['d', 'waiting']])
// Of several, those waiting go; the one recorded is left alone.
assert.deepEqual(changed(toggleDismissed([w, d, r])), [['w', 'dismissed']])
assert.equal(typeof toggleDismissed([r]), 'string')
assert.equal(typeof toggleDismissed([]), 'string')

assert.deepEqual(changed(unlinkNotifications([w, d, r])), [['r', 'waiting']])
assert.equal(typeof unlinkNotifications([w, d]), 'string')
{
  const off = { ...r, status: 'waiting' as const }
  // Put back until it is saved, and not dismissed before it is.
  assert.deepEqual(changed(unlinkNotifications([off])), [['r', 'recorded']])
  assert.equal(typeof toggleDismissed([off]), 'string')
  assert.match(recordHint(off, budgets), /交易留著/)
}

// ---------- what waits for :w

const next: Array<NotificationLine> = [
  { ...w, status: 'dismissed' },
  { ...d, status: 'waiting' },
  r,
]
assert.deepEqual(notificationBatches(next), [
  { dismiss: ['w'], restore: ['d'] },
])
assert.deepEqual(notificationBatches(next, 1), [
  { dismiss: ['w'], restore: [] },
  { dismiss: [], restore: ['d'] },
])
assert.deepEqual(notificationBatches(lines), [])

// New ones arrive meanwhile: the changes stay on their lines.
{
  const wants = wantsOf(next)
  const more = notificationLines([{ ...waiting, id: 'n' }, ...items], wants)
  assert.deepEqual(
    more.map((l) => [l.id, l.status]),
    [
      ['n', 'waiting'],
      ['w', 'dismissed'],
      ['d', 'waiting'],
      ['r', 'recorded'],
    ],
  )
  // Recorded meanwhile, it is not dismissed; saved, nothing waits.
  const later = notificationLines(
    [
      { ...recorded, id: 'w' },
      { ...dismissed, status: 'waiting' },
    ],
    wants,
  )
  assert.equal(later.filter(isNotificationChanged).length, 0)
}

// ---------- undo

{
  const before = stepOf([w, d])
  const undone = stepped(next, before)
  assert.equal(undone.filter(isNotificationChanged).length, 0)
  // Saved since: undoing wants the opposite of what was saved.
  const saved = notificationLines([{ ...waiting, status: 'dismissed' }])
  assert.deepEqual(notificationBatches(stepped(saved, before)), [
    { dismiss: [], restore: ['w'] },
  ])
  // Off its transaction and saved, it is not put back on it.
  const off = notificationLines([{ ...recorded, status: 'waiting' }])
  assert.equal(stepped(off, stepOf([r]))[0].status, 'waiting')
}

// ---------- the filter

const found = (text: string) => {
  const q = parseQuery(text, new Date(2026, 11, 28), PHONE_STATES)
  assert.ok(!('error' in q), JSON.stringify(q))
  const m = phoneMatcher(q)
  assert.ok(typeof m === 'function', JSON.stringify(m))
  return items.filter((n) => m(phoneFacts(n))).map((n) => n.id)
}
// The deleted are out of sight until they are asked for.
assert.deepEqual(found(''), ['w', 'r'])
assert.deepEqual(found('台新'), ['w'])
assert.deepEqual(found('is:deleted'), ['d'])
assert.deepEqual(found('台新 is:deleted'), ['d'])
assert.deepEqual(found('-is:deleted'), ['w', 'r'])
assert.deepEqual(found('台新 nt$350'), ['w'], 'every word, case ignored')
assert.deepEqual(found('福利中心'), ['r'], 'the payee recorded')
assert.deepEqual(found('-台新'), ['r'])
assert.deepEqual(found('is:todo is:deleted'), ['w', 'd'], 'either state')
assert.deepEqual(found('is:done'), ['r'])
assert.deepEqual(found('date:today -is:done'), ['w'])
assert.deepEqual(found('date:yesterday'), [])
{
  const q = parseQuery('cat:飲食')
  assert.ok(!('error' in q))
  assert.ok('error' in phoneMatcher(q))
}

console.log('phone-notifications: ok')
