// Run with: node --experimental-strip-types src/lib/accounts.test.ts
import assert from 'node:assert/strict'
import {
  accountCellText,
  accountCells,
  accountStatus,
  accountsFromCells,
  balancePatch,
  cardText,
  draftCard,
  kindPatch,
  limitGroupOf,
  lockedReason,
  newAccountRow,
  openingCellPatch,
  openingCellText,
  openingLines,
  rowAvailable,
  rowFromAccount,
  toAccountInput,
  validateAccount,
} from './accounts.ts'
import { loanFieldValues } from './loan.ts'
import type { Account, AccountRow, CardSettings } from './accounts.ts'
import type { CardValues } from './card-lines.ts'

const saved: Account = {
  id: 'bank',
  name: '台新',
  kind: 'bank',
  onBudget: true,
  closed: false,
  sortOrder: 0,
  balance: 50000,
  clearedBalance: 50000,
  hasActivity: true,
  card: null,
  friendId: null,
  groupId: null,
  reviewCount: 0,
  availableCredit: null,
}
const bank = rowFromAccount(saved)
assert.equal(accountStatus(bank), 'clean')
assert.equal(accountStatus({ ...bank, name: '台新活存' }), 'changed')
assert.equal(accountStatus({ ...bank, deleted: true }), 'deleted')

// A new account's kind is picked, its balance typed in its cell (ADR-137):
// a debt is typed as what is owed.
const fresh = newAccountRow('n', '2026-11-20')
assert.equal(accountStatus(fresh), 'new')
assert.ok(lockedReason(bank, 'kind'))
assert.equal(lockedReason(fresh, 'kind'), null)
assert.equal(lockedReason(fresh, 'balance'), null)
assert.equal(lockedReason(fresh, 'onBudget'), null)
assert.equal(accountCellText(fresh, 'kind'), '銀行')
const patched = (row: AccountRow, patch: Partial<AccountRow> | string) => {
  assert.equal(typeof patch, 'object', String(patch))
  return { ...row, ...(patch as Partial<AccountRow>) }
}
const wallet = patched(fresh, balancePatch(fresh, '1,200*2', 0))
assert.equal(wallet.openingBalance, 2400)
assert.equal(accountCellText(wallet, 'balance'), '2400')
assert.equal(typeof balancePatch(fresh, '12元', 0), 'string')
assert.equal(patched(fresh, balancePatch(fresh, '', 0)).openingBalance, 0)
// Changing the kind keeps the amount typed: a card's is what it owes.
const owing = patched(wallet, kindPatch(wallet, '信用卡'))
assert.equal(owing.kind, 'credit_card')
assert.equal(owing.onBudget, true)
assert.equal(owing.openingBalance, -2400)
assert.equal(accountCellText(owing, 'balance'), '2400')
assert.equal(lockedReason(owing, 'onBudget'), '信用卡一定計入預算')
assert.deepEqual(kindPatch(owing, 'credit_card'), {})
assert.equal(typeof kindPatch(owing, '股票'), 'string')
assert.equal(patched(owing, kindPatch(owing, '現金')).openingBalance, 2400)
// A bank account kept off budget stays so as cash; a loan is always off.
const offBudget = { ...wallet, onBudget: false }
assert.equal(patched(wallet, kindPatch(wallet, '貸款')).onBudget, false)
assert.equal(patched(offBudget, kindPatch(offBudget, '現金')).onBudget, false)

// Where it starts is under its line: the day, and a card's latest bill.
const today = new Date(2026, 10, 20)
assert.deepEqual(
  openingLines(fresh).map((l) => l.cells.map((c) => c.key)),
  [['openingDate']],
)
assert.deepEqual(openingLines(bank), [])
const [billLine, dateLine] = openingLines(owing)
const [billed, unbilled] = billLine.cells
assert.deepEqual(
  [billed.key, unbilled.key, dateLine.cells[0].key],
  ['openingBilled', 'openingUnbilled', 'openingDate'],
)
assert.equal(openingCellText(owing, unbilled, 0), '2400')
assert.equal(openingCellText(owing, billed, 0), '')
assert.equal(openingCellText(owing, dateLine.cells[0], 0), '11/20')
// Typing the bill keeps what is not billed; the balance is both.
const split = patched(owing, openingCellPatch(owing, billed, '3000', 0, today))
assert.equal(split.openingBilled, -3000)
assert.equal(split.openingBalance, -5400)
const less = patched(split, openingCellPatch(split, unbilled, '400', 0, today))
assert.equal(less.openingBalance, -3400)
assert.equal(openingCellText(less, billed, 0), '3000')
assert.equal(accountCellText(less, 'balance'), '3400')
assert.equal(
  patched(less, openingCellPatch(less, dateLine.cells[0], '11/5', 0, today))
    .openingDate,
  '2026-11-05',
)
assert.equal(
  typeof openingCellPatch(less, dateLine.cells[0], '', 0, today),
  'string',
)
assert.equal(typeof openingCellPatch(less, billed, 'abc', 0, today), 'string')
// The bill needs the card's days, and goes with :w apart from the rest.
const named = { ...less, name: '國泰 CUBE' }
assert.equal(validateAccount(named, [named])?.field, 'card')
const settled = {
  ...named,
  cardEdit: {
    statementDay: '5',
    dueAfter: false,
    dueDay: '25',
    limit: '',
    autopay: '',
    groupId: '',
    groupName: '',
    cardLimit: '',
    lastFour: '',
  },
}
assert.equal(validateAccount(settled, [settled]), null)
const sent = toAccountInput(settled, 0)
assert.equal(sent.openingBalance, -3400)
assert.equal(sent.openingBilled, -3000)
assert.equal(
  toAccountInput({ ...settled, openingBilled: 0 }, 0).openingBilled,
  undefined,
)

const card = {
  kind: 'credit_card' as const,
  onBudget: true,
  openingBalance: -3000,
  openingDate: '2026-11-01',
}
const visa: AccountRow = { ...fresh, ...card }

// Card settings edited in the lines under the card (ADR-117).
assert.equal(accountStatus({ ...visa, base: null }), 'new')
const savedVisa: AccountRow = {
  ...visa,
  base: {
    id: 'n',
    name: visa.name,
    kind: 'credit_card',
    onBudget: true,
    closed: false,
    sortOrder: 0,
    balance: -3000,
    clearedBalance: 0,
    hasActivity: true,
    card: {
      statementDay: 5,
      dueDay: 20,
      dueAfterStatement: false,
      creditLimit: null,
      autopayAccountId: null,
      lastFour: null,
      limitGroupId: null,
      limitGroupName: null,
      groupLimit: null,
    },
    friendId: null,
    groupId: null,
    reviewCount: 0,
    availableCredit: null,
  },
  card: {
    statementDay: 5,
    dueDay: 20,
    dueAfterStatement: false,
    creditLimit: null,
    autopayAccountId: null,
    lastFour: null,
    limitGroupId: null,
    limitGroupName: null,
    groupLimit: null,
  },
}
assert.equal(accountStatus(savedVisa), 'clean')
const edited = {
  ...savedVisa,
  cardEdit: {
    statementDay: '5',
    dueAfter: false,
    dueDay: '20',
    limit: '',
    autopay: '',
    groupId: '',
    groupName: '',
    cardLimit: '',
    lastFour: '',
  },
}
// Lines taken unchanged leave it clean; a new due day changes it.
assert.equal(accountStatus(edited), 'clean')
const later = { ...edited, cardEdit: { ...edited.cardEdit, dueDay: '25' } }
assert.equal(accountStatus(later), 'changed')
assert.deepEqual(toAccountInput(later, 0).card, {
  statementDay: 5,
  dueDay: 25,
  dueAfterStatement: false,
  creditLimit: null,
  autopayAccountId: null,
  lastFour: null,
  limitGroupId: null,
  limitGroupName: null,
  groupLimit: null,
})
// The server's fields come in an order of their own.
{
  const { statementDay, ...rest } = savedVisa.card as CardSettings
  const reordered = { ...rest, statementDay }
  const row = {
    ...edited,
    card: reordered,
    base: { ...savedVisa.base, card: reordered } as Account,
  }
  assert.equal(accountStatus(row), 'clean')
}
// A card's group is sent with the total its cards share (ADR-248).
const grouped = {
  ...edited,
  cardEdit: {
    ...edited.cardEdit,
    limit: '30000',
    groupId: 'g',
    groupName: '永豐信用卡',
    cardLimit: '8000',
  },
}
assert.equal(accountStatus(grouped), 'changed')
assert.deepEqual(toAccountInput(grouped, 0).card, {
  ...savedVisa.card,
  creditLimit: 8000,
  limitGroupId: 'g',
  limitGroupName: '永豐信用卡',
  groupLimit: 30000,
})
const total = {
  ...grouped,
  name: '國泰卡',
  cardEdit: { ...grouped.cardEdit, limit: '' },
}
assert.match(validateAccount(total, [total])?.message ?? '', /總額度/)
// What is available is the server's until the limits or the group's cards change.
{
  const settings = toAccountInput(grouped, 0).card as CardSettings
  const line = (id: string): AccountRow => ({
    ...savedVisa,
    id,
    card: settings,
    base: {
      ...(savedVisa.base as Account),
      id,
      card: settings,
      availableCredit: 5000,
    },
  })
  const [a, c] = [line('a'), line('c')]
  assert.equal(rowAvailable(a, [a, c, savedVisa], 0), 5000)
  assert.equal(rowAvailable(savedVisa, [a, c, savedVisa], 0), null)
  const joins = { ...savedVisa, cardEdit: grouped.cardEdit }
  assert.equal(rowAvailable(a, [a, c, joins], 0), 'unsaved')
  assert.equal(rowAvailable(joins, [a, c, joins], 0), 'unsaved')
  assert.equal(rowAvailable(a, [a, { ...c, deleted: true }], 0), 'unsaved')
  assert.equal(rowAvailable(a, [a, { ...c, closed: true }], 0), 'unsaved')
  const raised = { ...grouped.cardEdit, limit: '40000' }
  assert.equal(rowAvailable({ ...a, cardEdit: raised }, [a, c], 0), 'unsaved')
  const day = { ...grouped.cardEdit, dueDay: '21' }
  assert.equal(rowAvailable({ ...a, cardEdit: day }, [a, c], 0), 5000)
}
// A draft from before groups keeps the card in the one it is in now.
{
  const { groupId: _g, groupName: _n, cardLimit: _c, ...old } = later.cardEdit
  const draft = { ...later, cardEdit: old as CardValues }
  const inGroup = toAccountInput(grouped, 0).card as CardSettings
  const { cardEdit } = draftCard(draft, inGroup, 0)
  assert.deepEqual(cardEdit, { ...grouped.cardEdit, dueDay: '25' })
  assert.deepEqual(draftCard(draft, savedVisa.card, 0).cardEdit, later.cardEdit)
  assert.deepEqual(draftCard(grouped, savedVisa.card, 0), {
    card: savedVisa.card,
    cardEdit: grouped.cardEdit,
  })
}
// 結帳日 + N 天 is a change too, and is sent as such (ADR-148).
const afterward = {
  ...edited,
  cardEdit: { ...edited.cardEdit, dueAfter: true, dueDay: '18' },
}
assert.equal(accountStatus(afterward), 'changed')
assert.deepEqual(toAccountInput(afterward, 0).card, {
  statementDay: 5,
  dueDay: 18,
  dueAfterStatement: true,
  creditLimit: null,
  autopayAccountId: null,
  lastFour: null,
  limitGroupId: null,
  limitGroupName: null,
  groupLimit: null,
})
assert.equal(cardText(savedVisa.card), '5 結 · 20 繳')
assert.equal(
  cardText({
    statementDay: 5,
    dueDay: 18,
    dueAfterStatement: true,
    creditLimit: null,
    autopayAccountId: null,
    lastFour: null,
    limitGroupId: null,
    limitGroupName: null,
    groupLimit: null,
  }),
  '5 結 · 後 18 天繳',
)
const half = {
  ...edited,
  name: '國泰卡',
  cardEdit: { ...edited.cardEdit, dueDay: '' },
}
assert.equal(validateAccount(half, [half])?.field, 'card')
assert.equal(toAccountInput(half, 0).card, undefined)

// What is sent: an existing account only says what can change.
assert.deepEqual(toAccountInput({ ...visa, name: '國泰卡' }, 2), {
  id: 'n',
  name: '國泰卡',
  kind: 'credit_card',
  onBudget: true,
  openingBalance: -3000,
  openingDate: '2026-11-01',
  closed: false,
  sortOrder: 2,
})
assert.equal(toAccountInput(bank, 0).openingBalance, 0)

// Validation.
assert.equal(validateAccount({ ...fresh, name: ' ' }, [])?.field, 'name')
assert.equal(
  validateAccount({ ...fresh, name: '台新' }, [bank])?.message,
  '已經有叫「台新」的帳戶',
)
assert.equal(validateAccount({ ...bank, closed: true }, [])?.field, 'status')
assert.ok(validateAccount({ ...bank, deleted: true }, [])?.message)
assert.equal(
  validateAccount(
    { ...bank, base: { ...saved, hasActivity: false }, deleted: true },
    [],
  ),
  null,
)

// A loan's terms edited under its line go with :w.
const house: AccountRow = {
  ...newAccountRow('h', '2026-11-20'),
  name: '房貸',
  kind: 'loan',
  onBudget: false,
}
const terms = {
  ...loanFieldValues(null, 0, '2026-11-20'),
  principal: '1000000',
  months: '240',
  rates: [{ from: '2026-11-20', rate: '2' }],
}
assert.equal(
  toAccountInput({ ...house, loan: terms }, 0).loan?.principal,
  1000000,
)
assert.equal(toAccountInput(house, 0).loan, undefined)
assert.equal(accountStatus({ ...bank, kind: 'loan', loan: terms }), 'changed')
assert.match(
  validateAccount({ ...house, loan: { ...terms, principal: '' } }, [])
    ?.message ?? '',
  /^貸款條件：/,
)
assert.equal(validateAccount({ ...house, loan: terms }, []), null)
// Terms opened but left as they came are no terms: only what it owes.
const untouched = { ...house, loan: loanFieldValues(null, 0, '2026-11-20') }
assert.equal(validateAccount(untouched, []), null)
assert.equal(toAccountInput(untouched, 0).loan, undefined)
assert.ok(
  validateAccount(
    { ...untouched, base: { ...saved, id: 'h', kind: 'loan' } },
    [],
  ),
)

// Copied as spreadsheet cells, with a header, and pasted back as new accounts.
{
  const cells = accountCells([bank, { ...settled, base: null }], 0)
  assert.deepEqual(cells[0], [
    '名稱',
    '類型',
    '預算',
    '餘額',
    '已核對',
    '帳單',
    '狀態',
  ])
  assert.deepEqual(cells[1], [
    '台新',
    '銀行',
    '預算內',
    '50000',
    '50000',
    '',
    '使用中',
  ])
  // A debt as what is owed, as it is typed.
  assert.equal(cells[2][3], '3400')
  assert.equal(cells[2][5], '5 結 · 25 繳')
  let n = 0
  const make = () => newAccountRow(`p${++n}`, '2026-11-20')
  const back = accountsFromCells(cells, 0, make)
  assert.deepEqual(back.problems, [])
  assert.equal(back.rows.length, 2)
  assert.equal(back.rows[0].id, 'p1')
  assert.equal(back.rows[0].base, null)
  for (const k of ['name', 'kind', 'onBudget'] as const) {
    assert.equal(back.rows[0][k], bank[k], k)
    assert.equal(back.rows[1][k], settled[k], k)
  }
  assert.equal(back.rows[0].openingBalance, 50000)
  assert.equal(back.rows[1].openingBalance, -3400)
  // No header: the grid's order; a value that cannot be read leaves its line out.
  const loose = accountsFromCells(
    [
      ['皮夾', '現金', '預算外', '1,200'],
      ['股票', '期貨'],
      ['', '銀行', '', '10'],
      ['房貸', '貸款', '預算內', '2000000'],
    ],
    0,
    make,
  )
  assert.equal(loose.rows.length, 2)
  assert.equal(loose.rows[0].kind, 'cash')
  assert.equal(loose.rows[0].onBudget, false)
  assert.equal(loose.rows[0].openingBalance, 1200)
  // A loan is never on budget, whatever was pasted; what it owes is negative.
  assert.equal(loose.rows[1].onBudget, false)
  assert.equal(loose.rows[1].openingBalance, -2000000)
  assert.deepEqual(
    loose.problems.map((p) => p.line),
    [2, 3],
  )
  assert.match(loose.problems[0].message, /^類型：/)
  assert.match(loose.problems[1].message, /^名稱：/)
}

// The group a card's line is in, as edited; none once marked deleted.
const inGroup = {
  ...newAccountRow('g', '2026-12-29'),
  kind: 'credit_card' as const,
  card: { limitGroupId: 'one' } as CardSettings,
}
assert.equal(limitGroupOf(inGroup), 'one')
assert.equal(limitGroupOf({ ...inGroup, deleted: true }), null)
const moves = (groupId: string) => ({
  ...inGroup,
  cardEdit: { groupId } as CardValues,
})
assert.equal(limitGroupOf(moves('two')), 'two')
assert.equal(limitGroupOf(moves('')), null)
assert.equal(limitGroupOf(bank), null)

console.log('accounts: ok')
