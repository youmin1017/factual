import assert from 'node:assert/strict'
import {
  carrierBatch,
  carrierCellText,
  carrierHint,
  carrierLines,
  clearCarrierAccount,
  isCarrierChanged,
  mergeSavedCarriers,
  patchCarrierAccount,
} from './carriers.ts'
import type { CarrierLine } from './carriers.ts'
import type { InvoiceCarrier } from './invoices.ts'

const card = 'acc-card'
const bank = 'acc-bank'
const ctx = {
  accounts: new Map([
    [card, { id: card, name: '玉山卡', onBudget: true, closed: false }],
    [bank, { id: bank, name: '台新', onBudget: true, closed: false }],
    [
      'acc-friend',
      {
        id: 'acc-friend',
        name: '小明',
        onBudget: true,
        closed: false,
        splitting: 'friend' as const,
      },
    ],
  ]),
}

const carriers: Array<InvoiceCarrier> = [
  {
    id: 'car-phone',
    type: '3J0002',
    name: '',
    accountId: null,
    invoices: 12,
    lastDate: '2026-11-30',
  },
  {
    id: 'car-easy',
    type: '1K0001',
    name: '通勤卡',
    accountId: card,
    invoices: 3,
    lastDate: '2026-10-02',
  },
  {
    id: 'car-store',
    type: 'EK0002',
    name: '會員卡',
    accountId: null,
    invoices: 0,
    lastDate: null,
  },
]

const [phone, easy, store] = carrierLines(carriers)
for (const l of [phone, easy, store]) assert.equal(isCarrierChanged(l), false)

// Cells: the kind people know, the name given in the app, the account,
// how many invoices and the latest.
const cell = (l: CarrierLine, c: Parameters<typeof carrierCellText>[1]) =>
  carrierCellText(l, c, ctx)
assert.equal(cell(phone, 'kind'), '手機條碼')
assert.equal(cell(easy, 'kind'), '悠遊卡')
assert.equal(cell(store, 'kind'), '其他（EK0002）')
assert.equal(cell(easy, 'name'), '通勤卡')
assert.equal(cell(easy, 'account'), '玉山卡')
assert.equal(cell(phone, 'account'), '')
assert.equal(cell(phone, 'invoices'), '12')
assert.equal(cell(phone, 'last'), '2026/11/30')
assert.equal(cell(store, 'last'), '')
assert.match(carrierHint(easy, ctx), /玉山卡/)
assert.match(carrierHint(phone, ctx), /不是付款方式/)

// The account typed by name; empty is none; a friend's account pays nothing.
const typed = patchCarrierAccount(phone, ' 台新 ', ctx) as CarrierLine
assert.equal(typed.accountId, bank)
assert.equal(isCarrierChanged(typed), true)
assert.equal(
  (patchCarrierAccount(easy, '', ctx) as CarrierLine).accountId,
  null,
)
assert.equal(typeof patchCarrierAccount(phone, '小明', ctx), 'string')
assert.equal(typeof patchCarrierAccount(phone, '沒有這個', ctx), 'string')

// dd: no means of payment.
const cleared = clearCarrierAccount(easy) as CarrierLine
assert.equal(cleared.accountId, null)
assert.equal(typeof clearCarrierAccount(phone), 'string')

// :w sends the carriers changed, through the invoices batch.
assert.deepEqual(carrierBatch([typed, cleared, store]), {
  actions: [],
  carriers: [
    { carrierId: 'car-phone', accountId: bank },
    { carrierId: 'car-easy', accountId: null },
  ],
})
assert.deepEqual(carrierBatch([phone, easy]).carriers, [])

// After a save, a line changed meanwhile keeps its account.
const merged = mergeSavedCarriers(
  [{ ...carriers[0], accountId: bank }, carriers[1], carriers[2]],
  [cleared],
)
assert.equal(merged[0].accountId, bank)
assert.equal(isCarrierChanged(merged[0]), false)
assert.equal(merged[1].accountId, null)
assert.equal(isCarrierChanged(merged[1]), true)

console.log('carriers: ok')
