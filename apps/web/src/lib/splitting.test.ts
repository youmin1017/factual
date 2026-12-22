// Run with: node --experimental-strip-types src/lib/splitting.test.ts
import assert from 'node:assert/strict'
import {
  acceptLine,
  applyMemberPick,
  askedUsername,
  batchSize,
  becomesBlocked,
  becomesChoices,
  becomesHint,
  becomesPatch,
  becomesText,
  budgetOptions,
  budgetPatch,
  budgetText,
  changedSince,
  copyGroup,
  copyName,
  deleteBlocked,
  dropMember,
  editBlocked,
  editHint,
  editPatch,
  editText,
  expenseCount,
  groupsOf,
  heldWith,
  insertIndex,
  inviteHint,
  inviteLine,
  inviteText,
  inviteUrl,
  isBlankNewParty,
  keepOrder,
  lockedReason,
  memberBalance,
  memberGuides,
  memberKindPatch,
  memberLineId,
  memberLineLocked,
  memberOptions,
  membersText,
  mergesOf,
  mine,
  newPartyRow,
  partiesFromCells,
  partyBalanceHint,
  partyBalanceText,
  partyCells,
  partyPatch,
  partyProblemMessage,
  partyRows,
  partyStatus,
  pendingMerges,
  placeByKind,
  requestDetail,
  requestHint,
  requestText,
  rowFromFriend,
  rowFromGroup,
  rowIdOf,
  savedBecomes,
  shareLine,
  shareText,
  shareUrl,
  takeMember,
  toBatch,
  uninviteLine,
  unshareLine,
  validateParty,
  visibleLines,
} from './splitting.ts'
import type { Friend, Group } from './split.ts'
import type { GroupInvite, PartyKind, PartyRow } from './splitting.ts'

const friend = (
  id: string,
  name: string,
  extra: Partial<Friend> = {},
): Friend => ({
  id,
  displayName: name,
  placeholder: true,
  budgetId: 'b',
  accountId: `a-${id}`,
  balance: 0,
  expenseCount: 0,
  invite: null,
  share: null,
  iAllow: false,
  allowsMe: false,
  becomes: null,
  mine: true,
  ...extra,
})
const member = (userId: string, displayName: string, extra = {}) => ({
  userId,
  displayName,
  placeholder: true,
  mine: false,
  invite: null,
  becomes: null,
  role: 'member' as const,
  pending: false,
  paid: 0,
  share: 0,
  balance: 0,
  ...extra,
})
const trip: Group = {
  share: null,
  editPolicy: 'recorder',
  id: 'trip',
  name: '花蓮',
  currency: 'TWD',
  archived: false,
  createdBy: 'me',
  members: [
    member('me', '我', {
      role: 'admin',
      paid: 3000,
      share: 1000,
      balance: 2000,
    }),
    member('ming', '小明', { share: 1000, balance: -1000 }),
    member('hua', '小華', { share: 1000, balance: -1000 }),
  ],
  budgetId: 'b',
  accountId: 'a-trip',
  balance: 2000,
  expenseCount: 1,
}
const friends = [
  friend('ming', '小明', { expenseCount: 2, balance: 300 }),
  friend('hua', '小華'),
  friend('joe', 'Joe', { placeholder: false }),
]
const rows = partyRows([trip], friends, 'me')

// Groups first, then friends; the caller is not listed as a member.
assert.deepEqual(
  rows.map((r) => [r.kind, r.name]),
  [
    ['group', '花蓮'],
    ['friend', '小明'],
    ['friend', '小華'],
    ['friend', 'Joe'],
  ],
)
assert.deepEqual(rows[0].members, ['ming', 'hua'])
assert.equal(membersText(rows[0], rows), '小明、小華')
assert.ok(rows.every((r) => partyStatus(r, 'me') === 'clean'))
assert.equal(partyBalanceText(rows[0], 0), '2,000')
assert.equal(partyBalanceHint(rows[0], 0), '群組 欠我 2,000')
assert.equal(partyBalanceHint(rows[1], 0), '小明 欠我 300')
assert.equal(partyBalanceText(rows[2], 0), '0')
assert.equal(partyBalanceHint(rows[2], 0), '已結清')

// New lines go to the end of their kind; a kind change moves the line.
assert.equal(insertIndex(rows, 'group', 3), 1)
assert.equal(insertIndex(rows, 'friend', 0), 1)
assert.equal(insertIndex([], 'friend', 0), 0)
const added = [...rows, newPartyRow('n', 'friend')]
assert.deepEqual(
  placeByKind(added.with(4, { ...added[4], kind: 'group' }), 'n').map(
    (r) => r.id,
  ),
  ['trip', 'n', 'ming', 'hua', 'joe'],
)

// Cells and what can be changed.
assert.deepEqual(partyPatch('name', ' 阿明 '), { name: '阿明' })
assert.equal(typeof partyPatch('name', ' '), 'string')
assert.deepEqual(partyPatch('kind', '群組'), { kind: 'group' })
assert.equal(lockedReason(rows[3], 'name') !== null, true)
assert.equal(lockedReason(rows[1], 'kind') !== null, true)
assert.equal(lockedReason(newPartyRow('n', 'friend'), 'kind'), null)
assert.equal(lockedReason(rows[1], 'members') !== null, true)

// The members picker: friends not in the group, found by what is typed,
// and a new friend when nobody has that name.
const pick0 = { members: [...rows[0].members], added: [] }
assert.deepEqual(
  memberOptions(rows, rows[0], { members: ['ming'], added: [] }, '').map(
    (o) => o.value,
  ),
  ['hua', 'joe'],
)
// Joe has an account of their own: offered, to be invited (M15).
assert.deepEqual(memberOptions(rows, rows[0], pick0, ''), [
  { value: 'joe', label: 'Joe', hint: '有帳號：會收到邀請' },
])
assert.deepEqual(
  memberOptions(rows, rows[0], { members: [], added: [] }, '華').map(
    (o) => o.label,
  ),
  ['小華', '新增成員「華」'],
)
assert.deepEqual(
  memberOptions(rows, rows[0], { members: [], added: [] }, '小華').map(
    (o) => o.value,
  ),
  ['hua'],
)
// And not added again as a new friend of the same name.
assert.deepEqual(
  memberOptions(rows, rows[0], pick0, 'Joe').map((o) => o.value),
  ['joe'],
)
const withMei = takeMember(
  pick0,
  { value: 'new:小美', label: '新增朋友「小美」' },
  () => 'mei',
)
assert.deepEqual(withMei, {
  members: ['ming', 'hua', 'mei'],
  added: [{ id: 'mei', name: '小美' }],
})
// Members who paid or shared stay; others go.
assert.match(String(dropMember(withMei, rows[0], 'hua', rows)), /不能移除/)
const fresh = { ...newPartyRow('g', 'group'), name: '室友' }
assert.deepEqual(
  dropMember(
    { members: ['hua', 'mei'], added: withMei.added },
    fresh,
    'mei',
    rows,
  ),
  { members: ['hua'], added: [] },
)
// Applying sets the members and adds the new person (a member, not a
// friend, ADR-193) after the others.
const applied = applyMemberPick(rows, 'trip', withMei)
assert.notEqual(typeof applied, 'string')
const lines = applied as Array<PartyRow>
assert.deepEqual(lines[0].members, ['ming', 'hua', 'mei'])
assert.deepEqual(
  lines.map((r) => r.id),
  ['trip', 'ming', 'hua', 'joe', 'mei'],
)
assert.equal(lines[4].name, '小美')
assert.equal(lines[4].kind, 'person')
assert.equal(
  typeof applyMemberPick(rows, 'trip', { members: [], added: [] }),
  'string',
)

// Validation.
assert.equal(validateParty(rows[0], rows), null)
assert.equal(validateParty({ ...rows[2], name: '小明' }, rows)?.field, 'name')
assert.equal(
  validateParty({ ...rows[0], members: ['ming'] }, rows)?.message,
  '小華 還有群組裡的分帳，不能移除',
)
assert.equal(
  validateParty({ ...rows[0], archived: true }, rows)?.field,
  'archived',
)
assert.equal(
  validateParty({ ...newPartyRow('g', 'group'), name: '室友' }, rows)?.field,
  'members',
)

// Deleting: not while expenses keep them; a friend in a group stays a
// member there (ADR-193).
assert.match(deleteBlocked(rows[0], rows) ?? '', /封存/)
assert.match(deleteBlocked(rows[1], rows) ?? '', /分帳/)
assert.equal(deleteBlocked(rows[2], rows), null)
assert.equal(deleteBlocked(rows[3], rows), null)

// What :w sends: changes only, a new friend and the group naming them.
const edited: Array<PartyRow> = [
  { ...rows[0], name: '花蓮三日', members: ['ming', 'hua', 'new'] },
  rows[1],
  rows[2],
  { ...rows[3], deleted: true },
  { ...newPartyRow('new', 'friend'), name: '阿華' },
]
assert.deepEqual(toBatch(edited, 'me'), {
  friends: [{ id: 'new', displayName: '阿華', friend: true }],
  groups: [
    {
      id: 'trip',
      name: '花蓮三日',
      members: ['ming', 'hua', 'new'],
      archived: false,
    },
  ],
  deleteFriends: ['joe'],
  deleteGroups: [],
  invites: [],
  revokeInvites: [],
  requests: [],
  acceptRequests: [],
  declineRequests: [],
  shares: [],
  revokeShares: [],
  budgets: [],
  editRules: [],
  merges: [],
})

// Claim links (ADR-132): :invite marks a new one on a placeholder line, or
// copies the open one; :uninvite drops the new one or revokes the open one.
const ids = () => 'link'
const ming = rows[1]
assert.deepEqual(inviteLine(ming, ids), {
  invite: { id: 'link', action: 'new' },
})
assert.match(inviteLine(rows[0], ids) as string, /群組/)
assert.match(inviteLine(rows[3], ids) as string, /已經有自己的帳號/)
const invited: PartyRow = { ...ming, invite: { id: 'link', action: 'new' } }
assert.equal(partyStatus(invited, 'me'), 'changed')
assert.equal(inviteText(invited), '待儲存')
assert.match(inviteHint(invited), /:w/)
assert.match(inviteLine(invited, ids) as string, /:w/)
assert.deepEqual(uninviteLine(invited), { invite: null })
assert.equal(partyStatus({ ...invited, invite: null }, 'me'), 'clean')

const open = {
  id: 'old',
  token: 'tok',
  expiresAt: new Date(2026, 11, 7, 12).toISOString(),
}
const withLink = rowFromFriend(friend('ming', '小明', { invite: open }))
assert.equal(inviteLine(withLink, ids), 'copy')
assert.equal(inviteText(withLink), '有效')
assert.match(inviteHint(withLink), /12\/7 前有效/)
assert.deepEqual(uninviteLine(withLink), {
  invite: { id: 'old', action: 'revoke' },
})
const revoked: PartyRow = {
  ...withLink,
  invite: { id: 'old', action: 'revoke' },
}
assert.equal(inviteText(revoked), '將作廢')
// Inviting again after revoking makes a new link (it replaces the old one).
assert.deepEqual(inviteLine(revoked, ids), {
  invite: { id: 'link', action: 'new' },
})
assert.match(uninviteLine(rows[2]) as string, /沒有邀請連結/)
assert.equal(inviteText(rows[3]), '—')
assert.equal(
  inviteUrl('https://f.example', 'tok'),
  'https://f.example/join/tok',
)

assert.deepEqual(
  toBatch(
    [
      invited,
      revoked,
      { ...rows[2], deleted: true, invite: { id: 'x', action: 'new' } },
    ],
    'me',
  ),
  {
    friends: [],
    groups: [],
    deleteFriends: ['hua'],
    deleteGroups: [],
    invites: [{ id: 'link', friendId: 'ming' }],
    revokeInvites: ['old'],
    requests: [],
    acceptRequests: [],
    declineRequests: [],
    shares: [],
    revokeShares: [],
    budgets: [],
    editRules: [],
    merges: [],
  },
)
assert.equal(
  validateParty({ ...rows[3], invite: { id: 'x', action: 'new' } }, rows)
    ?.field,
  'invite',
)

// Friend requests (ADR-139): a new friend line named @username asks; open
// requests are lines after the friends, accepted with :accept and declined
// (or withdrawn) with dd.
const incoming = {
  userId: 'amy',
  username: 'amy',
  displayName: 'Amy',
  incoming: true,
  createdAt: '2026-11-20T00:00:00Z',
  replaces: null,
}
const outgoing = {
  ...incoming,
  userId: 'bob',
  username: 'bob',
  displayName: 'Bob',
  incoming: false,
}
const withRequests = partyRows([trip], friends, 'me', [incoming, outgoing])
assert.deepEqual(
  withRequests.map((r) => r.kind),
  ['group', 'friend', 'friend', 'friend', 'request', 'request'],
)
assert.equal(insertIndex(withRequests, 'friend', 99), 4)
assert.equal(
  insertIndex(
    withRequests.filter((r) => r.kind !== 'friend'),
    'friend',
    0,
  ),
  1,
)
const amy = withRequests[4]
const bob = withRequests[5]
assert.equal(partyStatus(amy, 'me'), 'clean')
assert.equal(requestText(amy), '想加你為朋友')
assert.match(requestHint(amy), /@amy.*:accept/)
assert.equal(requestText(bob), '等對方接受')
assert.deepEqual(acceptLine(amy), { accepted: true })
assert.match(acceptLine(bob) as string, /等對方接受/)
assert.match(acceptLine(rows[1]) as string, /:accept/)
assert.match(lockedReason(amy, 'name') ?? '', /:accept/)
assert.equal(deleteBlocked(bob, withRequests), null)
const asking: PartyRow = { ...newPartyRow('line', 'friend'), name: '@ Carol ' }
assert.equal(askedUsername(asking), 'Carol')
assert.equal(validateParty(asking, [...withRequests, asking]), null)
assert.equal(
  validateParty({ ...asking, name: '@' }, withRequests)?.field,
  'name',
)
assert.match(inviteLine(asking, ids) as string, /不需要/)
assert.deepEqual(
  toBatch(
    [
      ...withRequests.slice(0, 4),
      { ...amy, accepted: true },
      { ...bob, deleted: true },
      asking,
    ],
    'me',
  ),
  {
    friends: [],
    groups: [],
    deleteFriends: [],
    deleteGroups: [],
    invites: [],
    revokeInvites: [],
    requests: [{ id: 'line', username: 'Carol' }],
    acceptRequests: ['amy'],
    declineRequests: ['bob'],
    shares: [],
    revokeShares: [],
    budgets: [],
    editRules: [],
    merges: [],
  },
)
assert.equal(partyPatch('kind', '邀請'), '請從清單選：朋友或群組')
assert.ok(
  memberOptions(
    withRequests,
    withRequests[0],
    { members: [], added: [] },
    '@zed',
  ).every((o) => !o.value.startsWith('new:')),
)

// Share links (ADR-134): :share marks a new one or copies the open one,
// :unshare revokes; a group only by its admin.
assert.deepEqual(shareLine(rows[1], 'me', ids), {
  share: { id: 'link', action: 'new' },
})
assert.deepEqual(shareLine(rows[0], 'me', ids), {
  share: { id: 'link', action: 'new' },
})
assert.match(shareLine(rows[0], 'ming', ids) as string, /管理者/)
assert.match(shareLine(amy, 'me', ids) as string, /朋友邀請/)
const shared = rowFromGroup(
  {
    ...trip,
    share: { id: 's', token: 't', createdAt: '2026-11-20T00:00:00Z' },
  },
  'me',
)
assert.equal(shareLine(shared, 'me', ids), 'copy')
assert.equal(shareText(shared), '分享中')
assert.deepEqual(unshareLine(shared), { share: { id: 's', action: 'revoke' } })
assert.match(unshareLine(rows[1]) as string, /沒有分享連結/)
const sharing: PartyRow = { ...rows[1], share: { id: 'n', action: 'new' } }
assert.equal(partyStatus(sharing, 'me'), 'changed')
assert.equal(shareText(sharing), '儲存後產生連結')
const batch = toBatch(
  [sharing, { ...shared, share: { id: 's', action: 'revoke' } }],
  'me',
)
assert.deepEqual(batch.shares, [{ id: 'n', partyId: 'ming' }])
assert.deepEqual(batch.revokeShares, ['s'])
assert.deepEqual(batch.friends, [])
assert.deepEqual(
  batch.groups.map((g) => g.id),
  ['trip'],
)
assert.equal(shareUrl('https://f.example', 't'), 'https://f.example/s/t')

// The 帳本 column (ADR-129): writable budgets, of a saved group's currency.
const budgets = [
  {
    id: 'b',
    name: '家用',
    currency: 'TWD',
    role: 'owner' as const,
    isDefault: true,
  },
  {
    id: 'trip-b',
    name: '旅行',
    currency: 'TWD',
    role: 'editor' as const,
    isDefault: false,
  },
  {
    id: 'usd',
    name: '美金',
    currency: 'USD',
    role: 'owner' as const,
    isDefault: false,
  },
  {
    id: 'ro',
    name: '爸媽的',
    currency: 'TWD',
    role: 'viewer' as const,
    isDefault: false,
  },
]
assert.deepEqual(
  budgetOptions(rows[0], budgets).map((b) => b.id),
  ['b', 'trip-b'],
)
assert.deepEqual(
  budgetOptions(rows[1], budgets).map((b) => b.id),
  ['b', 'trip-b', 'usd'],
)
assert.equal(budgetText(rows[1], budgets), '家用')
assert.equal(budgetText(newPartyRow('n', 'friend'), budgets), '家用')
assert.equal(budgetText(amy, budgets), '—')
assert.deepEqual(budgetPatch(rows[0], '旅行', budgets), { budgetId: 'trip-b' })
assert.match(budgetPatch(rows[0], '美金', budgets) as string, /TWD/)
assert.match(budgetPatch(rows[1], '爸媽的', budgets) as string, /能記帳/)
const movedTrip: PartyRow = { ...rows[0], budgetId: 'trip-b' }
assert.equal(partyStatus(movedTrip, 'me'), 'changed')
assert.deepEqual(toBatch([movedTrip, rows[1]], 'me').budgets, [
  { partyId: 'trip', budgetId: 'trip-b' },
])
const newFriend: PartyRow = {
  ...newPartyRow('nf', 'friend'),
  name: '新朋友',
  budgetId: 'trip-b',
}
assert.deepEqual(toBatch([newFriend], 'me').budgets, [
  { partyId: 'nf', budgetId: 'trip-b' },
])
assert.deepEqual(toBatch([{ ...newFriend, budgetId: null }], 'me').budgets, [])
assert.match(lockedReason(asking, 'budget') ?? '', /接受/)

// Group invites (M15): :accept into the budget of the 帳本 cell, dd declines.
const kenting = partyRows(
  [],
  [],
  'me',
  [],
  [
    {
      groupId: 'kenting',
      name: '墾丁',
      currency: 'TWD',
      invitedBy: '阿明',
      createdAt: '2026-11-20T00:00:00Z',
      replaces: null,
      expenseCount: 0,
      net: 0,
    },
  ],
)[0]
assert.equal(kenting.kind, 'request')
assert.equal(requestText(kenting), '邀請你加入')
assert.match(requestHint(kenting), /阿明 邀請你加入「墾丁」；/)
// The phone says the same without the grid's keys (ADR-234).
assert.equal(requestDetail(kenting), '阿明 邀請你加入「墾丁」')
assert.doesNotMatch(requestDetail(amy), /:accept|dd/)
// Expenses recorded before answering (ADR-220): counted and said.
const named: PartyRow = {
  ...kenting,
  base: { ...(kenting.base as GroupInvite), expenseCount: 2, net: -560 },
}
assert.equal(expenseCount(named), 2)
assert.match(
  requestHint(named),
  /已經有 2 筆分帳記了你（你欠群組 560，gx 先看）/,
)
assert.equal(lockedReason(kenting, 'budget'), null)
assert.match(lockedReason(kenting, 'name') ?? '', /:accept/)
assert.deepEqual(
  budgetOptions(kenting, budgets).map((b) => b.id),
  ['b', 'trip-b'],
)
const joining: PartyRow = {
  ...kenting,
  ...(acceptLine(kenting) as Partial<PartyRow>),
  budgetId: 'trip-b',
}
assert.equal(requestText(joining), '將加入')
const answer = toBatch([joining], 'me')
assert.deepEqual(answer.acceptRequests, ['kenting'])
assert.deepEqual(answer.budgets, [{ partyId: 'kenting', budgetId: 'trip-b' }])
assert.deepEqual(
  toBatch([{ ...kenting, deleted: true }], 'me').declineRequests,
  ['kenting'],
)

// Who may change expenses (ADR-128): a registered friend is let or not,
// a group's admin picks the rule.
const joeRow = rows[3]
assert.equal(editText(joeRow), '只有我')
assert.equal(editBlocked(joeRow, 'me'), null)
assert.match(editBlocked(rows[2], 'me') ?? '', /帳號/)
assert.equal(editBlocked(rows[0], 'me'), null)
assert.match(editBlocked(rows[0], 'ming') ?? '', /管理者/)
assert.deepEqual(editPatch('所有成員'), { editPolicy: 'members' })
assert.match(editPatch('誰都行') as string, /清單/)
const letJoe: PartyRow = { ...joeRow, allowEdits: true }
assert.equal(editText(letJoe), '對方可改')
assert.match(editHint(joeRow), /互相修改/)
assert.equal(partyStatus(letJoe, 'me'), 'changed')
assert.deepEqual(
  toBatch([letJoe, { ...rows[0], editPolicy: 'recorder_admin' }], 'me')
    .editRules,
  [
    { partyId: 'joe', allow: true, policy: null },
    { partyId: 'trip', allow: null, policy: 'recorder_admin' },
  ],
)
assert.deepEqual(toBatch([letJoe], 'me').friends, [])
// A friend's 可修改 or 帳本 alone is something to save.
assert.equal(batchSize(toBatch([letJoe], 'me')), 1)
assert.equal(batchSize(toBatch([{ ...joeRow, budgetId: 'trip-b' }], 'me')), 1)
assert.equal(batchSize(toBatch([joeRow], 'me')), 0)

// Who a placeholder really is (M16, ADR-153): `@username` or another
// placeholder of the caller's in the 設定為 cell; :w asks first.
const hua = rows[2]
assert.equal(becomesText(hua, rows), '')
assert.equal(becomesText(rows[3], rows), '—')
assert.match(becomesBlocked(rows[3]) ?? '', /帳號/)
assert.match(becomesBlocked(newPartyRow('n', 'friend')) ?? '', /:w/)
assert.equal(becomesBlocked(hua), null)
assert.deepEqual(becomesPatch(hua, ' @ming ', rows), {
  becomes: { username: 'ming' },
})
assert.deepEqual(becomesPatch(hua, '小明', rows), {
  becomes: { placeholderId: 'ming' },
})
assert.deepEqual(becomesPatch(hua, '', rows), { becomes: null })
assert.match(becomesPatch(hua, 'Joe', rows) as string, /@帳號/)
assert.match(becomesPatch(hua, '@', rows) as string, /帳號/)
assert.deepEqual(
  becomesChoices(hua, rows).map((r) => r.id),
  ['ming'],
)
const setHua: PartyRow = { ...hua, becomes: { username: 'ming' } }
assert.equal(partyStatus(setHua, 'me'), 'changed')
assert.equal(becomesText(setHua, rows), '@ming')
assert.match(becomesHint(setHua, rows), /:w.*不能復原/)
assert.deepEqual(pendingMerges([...rows.slice(0, 2), setHua]), ['小華 → @ming'])
assert.deepEqual(toBatch([setHua], 'me').merges, [
  { friendId: 'hua', username: 'ming', placeholderId: null },
])
assert.deepEqual(toBatch([setHua], 'me').friends, [])
assert.match(inviteLine(setHua, ids) as string, /設定為/)
// Saved and waiting for the target's answers.
const waitingHua = rowFromFriend(
  friend('hua', '小華', {
    becomes: {
      userId: 'u-ming',
      displayName: '明',
      username: 'ming',
      placeholder: false,
      waitingFriend: true,
      waitingGroups: ['花蓮'],
    },
  }),
)
assert.deepEqual(waitingHua.becomes, { username: 'ming' })
assert.equal(partyStatus(waitingHua, 'me'), 'clean')
assert.match(becomesHint(waitingHua, rows), /接受朋友邀請.*「花蓮」/)
const cleared: PartyRow = { ...waitingHua, becomes: null }
assert.deepEqual(toBatch([cleared], 'me').merges, [
  { friendId: 'hua', username: null, placeholderId: null },
])
assert.deepEqual(pendingMerges([cleared]), [])
// A request sent because of a setting says what it brings.
const bringing = partyRows([], [], 'me', [
  { ...incoming, replaces: { name: '阿明', expenses: 2, net: -600 } },
])[0]
assert.match(requestHint(bringing), /「阿明」設定為你.*2 筆.*你欠對方 600/)
assert.equal(
  partyProblemMessage('named_twice', 'expenses name both: 11/5 民宿'),
  '有分帳同時列了這兩位（11/5 民宿），先修改或刪除那些分帳再設定',
)
// Standard mode asks for each setting as it saves it, and takes back one not confirmed.
assert.deepEqual(mergesOf([...rows.slice(0, 2), setHua]), [
  { id: 'hua', text: '小華 → @ming' },
])
assert.equal(savedBecomes(setHua), null)
assert.deepEqual(savedBecomes(waitingHua), { username: 'ming' })

// Standard mode (ADR-155): what waits with a held line, the page's order,
// a line changed while its save was out.
{
  const newbie: PartyRow = { ...newPartyRow('nb', 'friend'), name: '阿新' }
  const camp: PartyRow = {
    ...newPartyRow('camp', 'group'),
    name: '露營',
    members: ['nb', 'hua'],
  }
  const page = [rows[0], camp, rows[1], rows[2], newbie]
  assert.deepEqual([...heldWith(page, new Set(['nb']))].toSorted(), [
    'camp',
    'nb',
  ])
  assert.deepEqual([...heldWith(page, new Set(['hua']))], ['hua'])
  // A deleted friend still in a held group waits with it.
  const gone: PartyRow = { ...rows[1], deleted: true }
  assert.deepEqual(
    [...heldWith([rows[0], gone, rows[2]], new Set(['trip']))].toSorted(),
    ['ming', 'trip'],
  )
  const reloaded = partyRows([trip], friends, 'me', [incoming])
  assert.deepEqual(
    keepOrder(reloaded, ['hua', 'joe', 'ming', 'trip']).map((r) => r.id),
    ['trip', 'hua', 'joe', 'ming', reloaded[4].id],
  )
  // Renamed while a share link was being made: the rename stays, the link does not.
  const sent: PartyRow = { ...rows[2], share: { id: 'l', action: 'new' } }
  const now: PartyRow = { ...sent, name: '華仔' }
  const again = changedSince(sent, now, rows[2])
  assert.ok(again)
  assert.equal(again.name, '華仔')
  assert.equal(again.share, null)
  assert.equal(changedSince(sent, now, undefined), null)
}

// Copied as spreadsheet cells, with a header; pasted back as new lines.
{
  const cells = partyCells([rows[0], rows[1]], rows, budgets, 0)
  assert.deepEqual(cells[0], ['名稱', '類型', '成員', '帳本', '筆數', '往來'])
  assert.deepEqual(cells[1].slice(0, 5), [
    '花蓮',
    '群組',
    '小明、小華',
    '家用',
    '1',
  ])
  assert.deepEqual(cells[2].slice(0, 2), ['小明', '朋友'])
  let n = 0
  const make = (kind: PartyKind) => newPartyRow(`p${++n}`, kind)
  // The page's own lines clash with their names.
  const own = partiesFromCells(cells, rows, budgets, make)
  assert.equal(own.rows.length, 0)
  assert.match(own.problems[0].message, /^名稱：已經有/)
  const pasted = partiesFromCells(
    [
      ['名稱', '類型', '成員', '帳本'],
      ['阿美', '', '', '旅行'],
      ['墾丁', '群組', '阿美、小華（邀請中）', ''],
      ['綠島', '群組', '沒這人', ''],
      ['', '朋友'],
    ],
    rows,
    budgets,
    make,
  )
  assert.deepEqual(
    pasted.rows.map((r) => [r.kind, r.name, r.members, r.budgetId]),
    [
      ['friend', '阿美', [], 'trip-b'],
      ['group', '墾丁', [pasted.rows[0].id, 'hua'], null],
    ],
  )
  assert.deepEqual(
    pasted.problems.map((p) => p.line),
    [3, 4],
  )
  assert.match(pasted.problems[0].message, /^成員：/)
  // No header: names, then kinds, members and budgets in order.
  const loose = partiesFromCells([['小美'], ['@carol']], rows, budgets, make)
  assert.deepEqual(
    loose.rows.map((r) => [r.kind, r.name]),
    [
      ['friend', '小美'],
      ['friend', '@carol'],
    ],
  )
  const copy = copyGroup(rows[0], rows, 'dup')
  assert.equal(copy.name, '花蓮（複製）')
  assert.deepEqual(copy.members, ['ming', 'hua'])
  assert.equal(partyStatus(copy, 'me'), 'new')
  assert.equal(copyName('花蓮', [...rows, copy]), '花蓮（複製 2）')
}

// A new line with nothing in it is left out by :w (ADR-166).
{
  const blank = newPartyRow('b', 'group')
  assert.ok(isBlankNewParty(blank))
  assert.ok(!isBlankNewParty({ ...blank, name: '日本旅行' }))
  assert.ok(!isBlankNewParty({ ...blank, members: ['ming'] }))
  assert.ok(!isBlankNewParty({ ...blank, budgetId: 'b2' }))
}

// People start in groups (ADR-193): members who are not friends are rows of
// their own, shown only under their unfolded groups; a member line's 類型
// turns a member into a friend and back, the same person.
{
  const office: Group = {
    ...trip,
    id: 'office',
    name: '公司',
    members: [
      member('me', '我', { role: 'admin' }),
      member('ming', '小明'),
      member('allen', 'Allen', { mine: true, balance: -300 }),
      member('cora', 'Cora'),
      member('kim', 'Kim', { placeholder: false }),
    ],
  }
  const team: Group = {
    ...trip,
    id: 'team',
    name: '專案',
    members: [
      member('me', '我', { role: 'admin' }),
      member('allen', 'Allen', { mine: true }),
    ],
  }
  const all = partyRows([office, team], [friend('ming', '小明')], 'me')
  // Allen is one person in both groups, not a friend; nor are Cora (someone
  // else's) and Kim (registered).
  assert.deepEqual(
    all.map((r) => [r.kind, r.id]),
    [
      ['group', 'office'],
      ['group', 'team'],
      ['friend', 'ming'],
      ['person', 'allen'],
      ['person', 'cora'],
      ['person', 'kim'],
    ],
  )
  assert.ok(all.every((r) => partyStatus(r, 'me') === 'clean'))
  const allen = all[3]
  const cora = all[4]
  const kim = all[5]
  assert.ok(mine(allen) && !mine(cora) && mine(all[2]))
  assert.deepEqual(
    groupsOf(all, 'allen').map((g) => g.id),
    ['office', 'team'],
  )

  // Folded, the people are not lines; unfolded, each member is, under its
  // group, with an id of its own that stands for the person.
  assert.deepEqual(
    visibleLines(all, new Set()).map((l) => l.id),
    ['office', 'team', 'ming'],
  )
  const shown = visibleLines(all, new Set(['office']))
  assert.deepEqual(
    shown.map((l) => l.id),
    [
      'office',
      'office/ming',
      'office/allen',
      'office/cora',
      'office/kim',
      'team',
      'ming',
    ],
  )
  // The tree lines: from the group's arrow down, a branch to each member,
  // the last one ending there; nothing on the lines after.
  assert.deepEqual(
    memberGuides(shown).map((g) => g.map((x) => x.kind).join()),
    ['start', 'tee', 'tee', 'tee', 'end', '', ''],
  )
  assert.deepEqual(
    memberGuides(visibleLines(all, new Set())).map((g) => g.length),
    [0, 0, 0],
  )
  assert.deepEqual(shown[2].ref, { group: 'office', user: 'allen' })
  assert.equal(shown[2].kind, 'person')
  assert.equal(shown[1].kind, 'friend')
  assert.equal(memberLineId('office', 'allen'), 'office/allen')
  assert.equal(rowIdOf('office/allen'), 'allen')
  assert.equal(rowIdOf('allen'), 'allen')
  assert.equal(memberBalance(all, { group: 'office', user: 'allen' }), -300)

  // The picker offers the people of the groups (not registered ones who
  // are not friends), so a second Allen is not made.
  assert.deepEqual(
    memberOptions(all, all[1], { members: ['allen'], added: [] }, '').map(
      (o) => o.value,
    ),
    ['ming', 'cora'],
  )
  assert.deepEqual(
    memberOptions(all, all[1], { members: [], added: [] }, 'Allen').map(
      (o) => o.value,
    ),
    ['allen'],
  )
  assert.equal(
    memberOptions(all, all[1], { members: [], added: [] }, 'All')[0].hint,
    '在「公司」、「專案」',
  )

  // 成員 ⇄ 朋友: Allen becomes a friend; a registered member is asked by
  // their username; a friend with direct expenses stays one.
  assert.deepEqual(memberKindPatch(allen, '朋友'), { kind: 'friend' })
  assert.deepEqual(memberKindPatch(allen, '成員'), {})
  assert.match(memberKindPatch(kim, '朋友') as string, /@帳號/)
  assert.match(
    memberKindPatch(
      rowFromFriend(friend('ming', '小明', { expenseCount: 1 })),
      '成員',
    ) as string,
    /直接的分帳/,
  )
  // Only the one who added a person renames, invites or sets them.
  assert.equal(memberLineLocked(allen, 'name'), null)
  assert.match(memberLineLocked(cora, 'name') ?? '', /別人新增/)
  assert.match(inviteLine(cora, () => 'l') as string, /別人新增/)
  assert.deepEqual(
    inviteLine(allen, () => 'l'),
    {
      invite: { id: 'l', action: 'new' },
    },
  )
  assert.match(memberLineLocked(allen, 'budget') ?? '', /成員列/)
  assert.match(deleteBlocked(allen, all) ?? '', /成員欄移除/)

  // What :w sends: Allen made a friend, Ming only a member, Cora befriended
  // (someone else's, under her own name), a new person by name.
  const changed = all.map((r) =>
    r.id === 'allen' || r.id === 'cora'
      ? { ...r, kind: 'friend' as const }
      : r.id === 'ming'
        ? { ...r, kind: 'person' as const }
        : r,
  )
  changed.push({ ...newPartyRow('dan', 'person'), name: 'Dan' })
  changed[0] = { ...changed[0], members: [...changed[0].members, 'dan'] }
  assert.deepEqual(toBatch(changed, 'me').friends, [
    { id: 'ming', displayName: '小明', friend: false },
    { id: 'allen', displayName: 'Allen', friend: true },
    { id: 'cora', displayName: 'Cora', friend: true },
    { id: 'dan', displayName: 'Dan', friend: false },
  ])
  assert.deepEqual(toBatch(changed, 'me').deleteFriends, [])
  assert.deepEqual(toBatch(changed, 'me').budgets, [])
  // Ming, a member now, is still shown under the group and not among the
  // friends.
  assert.deepEqual(
    visibleLines(changed, new Set()).map((l) => l.id),
    ['office', 'team', 'allen', 'cora'],
  )
  // An invite for a person is sent like a friend's.
  const invitedAllen = all.map((r) =>
    r.id === 'allen'
      ? { ...r, invite: { id: 'l', action: 'new' as const } }
      : r,
  )
  assert.deepEqual(toBatch(invitedAllen, 'me').invites, [
    { id: 'l', friendId: 'allen' },
  ])
  assert.deepEqual(toBatch(invitedAllen, 'me').friends, [])
  // Two people of the caller's of one name are told apart; someone else's
  // of the same name is not the caller's to rename.
  assert.equal(validateParty({ ...allen, name: '小明' }, all)?.field, 'name')
  assert.equal(validateParty({ ...cora, name: '小明' }, all), null)
}

console.log('splitting: ok')
