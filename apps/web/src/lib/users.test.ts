// Run with: node --experimental-strip-types src/lib/users.test.ts
import assert from 'node:assert/strict'
import {
  accountLines,
  approveCommand,
  deleteBlocked,
  groupOf,
  isOAuthLine,
  linkUrl,
  lockedReason,
  loginText,
  mcpCommand,
  newJoinRow,
  newResetRow,
  newTokenLine,
  noPasswords,
  ownLines,
  passwordProblem,
  profileChange,
  rebaseUserLines,
  rowFromEmail,
  settingCommand,
  settingsText,
  toBatch,
  tokenAccessText,
  tokenBatch,
  tokenChanged,
  tokenLines,
  tokenProblem,
  tokenUsedText,
  unlinkProblem,
  userPatch,
  userRows,
  userStatus,
  usernameOf,
  validEmail,
  validateUserRow,
  whenText,
} from './users.ts'
import type { OpenLink, UserRow, UserSummary } from './users.ts'

const user = (
  id: string,
  username: string,
  extra: Partial<UserSummary> = {},
): UserSummary => ({
  id,
  username,
  displayName: username.toUpperCase(),
  role: 'member',
  active: true,
  hasPassword: true,
  identities: 0,
  lastLoginAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  ...extra,
})

const link = (id: string, extra: Partial<OpenLink> = {}): OpenLink => ({
  id,
  purpose: 'join',
  userId: null,
  note: '',
  createdBy: 'ADMIN',
  createdAt: '2026-11-20T00:00:00Z',
  expiresAt: '2026-11-27T00:00:00Z',
  token: null,
  ...extra,
})

const users = [
  user('me', 'admin', { role: 'admin' }),
  user('ming', 'ming', { identities: 2 }),
]

// Users first, then the links, oldest first.
{
  const rows = userRows(users, [
    link('late', { createdAt: '2026-11-21T00:00:00Z' }),
    link('early', { purpose: 'reset', userId: 'ming' }),
  ])
  assert.deepEqual(
    rows.map((r) => r.id),
    ['me', 'ming', 'early', 'late'],
  )
  assert.equal(rows[2].kind, 'reset')
  assert.equal(usernameOf(rows[2], rows), 'ming')
  assert.ok(rows.every((r) => userStatus(r) === 'clean'))
  assert.equal(loginText(rows[1]), '密碼、第三方 2')
  assert.equal(whenText(rows[0]), '還沒登入過')
  assert.match(whenText(rows[3]), /前有效$/)
}

// The caller cannot change their own role or disable themselves.
{
  const [me, ming] = userRows(users, [])
  assert.ok(lockedReason(me, 'role', 'me'))
  assert.ok(lockedReason(me, 'active', 'me'))
  assert.equal(lockedReason(ming, 'role', 'me'), null)
  assert.ok(lockedReason(ming, 'detail', 'me'), 'names are the user’s own')
  // Only a new link's note is typed.
  assert.equal(lockedReason(newJoinRow('n'), 'detail', 'me'), null)
  assert.ok(lockedReason(userRows([], [link('x')])[0], 'detail', 'me'))
}

// Roles are picked by their names.
{
  const ming = userRows(users, [])[1]
  const admin = userPatch(ming, 'role', '管理員')
  assert.ok(typeof admin !== 'string')
  assert.equal(admin.role, 'admin')
  assert.equal(userStatus(admin), 'changed')
  assert.equal(typeof userPatch(ming, 'role', 'owner'), 'string')
}

// The batch: changed users, new links (dropped ones left out), revoked links.
{
  const rows = userRows(users, [link('old'), link('keep')])
  const edited = [
    rows[0],
    { ...rows[1], active: false },
    { ...rows[2], deleted: true },
    rows[3],
    newJoinRow('new', ' 阿華 '),
    newResetRow('reset', 'ming'),
    { ...newJoinRow('gone'), deleted: true },
  ]
  assert.deepEqual(toBatch(edited), {
    users: [{ id: 'ming', role: 'member', active: false }],
    links: [
      { id: 'new', purpose: 'join', userId: null, note: '阿華' },
      { id: 'reset', purpose: 'reset', userId: 'ming', note: '' },
    ],
    revoke: ['old'],
    settings: null,
    emails: [],
    removeEmails: [],
  })
  assert.equal(validateUserRow(edited[5], edited), null)
  assert.ok(validateUserRow(newResetRow('r', 'nobody'), edited))
}

// Members may make join links when the admin says so (ADR-131).
{
  const off = { membersCanInvite: false }
  assert.deepEqual(settingCommand('set invite', off, true), {
    membersCanInvite: true,
  })
  assert.deepEqual(
    settingCommand('set  noinvite', { membersCanInvite: true }, true),
    off,
  )
  assert.match(settingCommand('set invite', off, false) as string, /管理員/)
  assert.match(settingCommand('set nonsense', off, true) as string, /不認得/)
  assert.match(settingsText(off), /只有管理員/)
  assert.deepEqual(toBatch([], { membersCanInvite: true }).settings, {
    membersCanInvite: true,
  })
}

// Approved emails (ADR-133): `:approve <email> <note>` adds a line, saved
// with the batch; dd removes a saved one.
{
  const typed = approveCommand('approve Hua@Corp.test 阿華的', true, 'e1')
  assert.ok(typeof typed !== 'string')
  assert.equal(typed.username, 'hua@corp.test')
  assert.equal(typed.note, '阿華的')
  assert.match(approveCommand('approve x@y.z', false, 'e2') as string, /管理員/)
  const empty = approveCommand('approve', true, 'e3') as UserRow
  assert.equal(validateUserRow(empty, [empty])?.field, 'name')
  assert.ok(
    validEmail('a@b.c') && !validEmail('a b@c.d') && !validEmail('ab.c'),
  )
  const saved = rowFromEmail({
    id: 'e0',
    email: 'ming@corp.test',
    note: '',
    createdBy: 'admin',
    createdAt: '2026-11-20T00:00:00Z',
  })
  assert.equal(validateUserRow(typed, [saved, typed]), null)
  assert.equal(
    validateUserRow({ ...typed, username: 'ming@corp.test' }, [saved])?.field,
    'name',
  )
  assert.equal(
    validateUserRow({ ...typed, id: 'e4', username: 'hua@corp.test' }, [typed])
      ?.message,
    '這個 email 已經核准了',
  )
  assert.match(lockedReason(saved, 'name', 'me') ?? '', /dd/)
  assert.equal(lockedReason(typed, 'detail', 'me'), null)
  assert.deepEqual(userPatch(typed, 'name', 'A@B.C'), {
    ...typed,
    username: 'a@b.c',
  })
  assert.equal(loginText(saved), '用第三方帳號登入即註冊')
  const batch = toBatch([typed, { ...saved, deleted: true }])
  assert.deepEqual(batch.emails, [
    { id: 'e1', email: 'hua@corp.test', note: '阿華的' },
  ])
  assert.deepEqual(batch.removeEmails, ['e0'])
  assert.deepEqual(batch.links, [])
  assert.deepEqual(batch.revoke, [])
}

// Users are not deleted; links lead to the join or reset page.
{
  const [me] = userRows(users, [])
  assert.ok(deleteBlocked(me))
  assert.equal(deleteBlocked(newJoinRow('n')), null)
  assert.equal(
    linkUrl('https://money.test', newJoinRow('n'), 'tok'),
    'https://money.test/join/tok',
  )
  assert.equal(
    linkUrl('https://money.test', newResetRow('r', 'ming'), 'tok'),
    'https://money.test/reset/tok',
  )
}

// The caller's own line is their profile: names typed, sent apart from the batch.
{
  const rows = userRows(users, [])
  assert.equal(lockedReason(rows[0], 'name', 'me'), null)
  assert.equal(lockedReason(rows[0], 'detail', 'me'), null)
  assert.ok(lockedReason(rows[1], 'name', 'me'))
  // Without the permission, nobody else's role or access.
  assert.ok(lockedReason(rows[1], 'role', 'me', false))
  assert.ok(lockedReason(rows[1], 'active', 'me', false))
  const renamed = userPatch(rows[0], 'name', ' boss ')
  assert.ok(typeof renamed !== 'string')
  assert.equal(renamed.username, 'boss')
  assert.equal(typeof userPatch(rows[0], 'name', 'two words'), 'string')
  assert.equal(typeof userPatch(rows[0], 'detail', ''), 'string')
  const edited = [renamed, rows[1]]
  assert.deepEqual(profileChange(edited, 'me'), {
    username: 'boss',
    displayName: 'ADMIN',
  })
  assert.equal(profileChange(rows, 'me'), null)
  assert.deepEqual(toBatch(edited).users, [], 'names do not go in the batch')
  assert.equal(userStatus(renamed), 'changed')
}

// Under the caller's line: the password group, then the accounts group.
{
  const identity = {
    id: 'i1',
    providerCode: 'old',
    providerName: 'Old',
    providerIcon: '',
    email: 'me@old.test',
    createdAt: '2026-11-01T00:00:00Z',
    lastLoginAt: null,
  }
  const accounts = accountLines(
    [{ code: 'google', name: 'Google', icon: 'google' }],
    [identity],
  )
  assert.deepEqual(
    accounts.map((a) => [a.code, a.disabled, a.identity?.id ?? null]),
    [
      ['google', false, null],
      ['old', true, 'i1'],
    ],
  )
  const closed = ownLines(new Set(), true, accounts)
  assert.deepEqual(
    closed.map((l) => l.kind),
    ['group', 'group', 'group'],
  )
  const open = ownLines(new Set(['password', 'accounts']), false, accounts)
  assert.deepEqual(
    open.map((l) =>
      l.kind === 'password'
        ? l.field
        : l.kind === 'account'
          ? l.account.code
          : l.kind === 'token'
            ? l.token.id
            : l.group,
    ),
    ['password', 'next', 'again', 'accounts', 'google', 'old', 'tokens'],
    'no current password to ask for when there is none',
  )
  assert.deepEqual(open.map(groupOf), [
    'password',
    'password',
    'password',
    'accounts',
    'accounts',
    'accounts',
    'tokens',
  ])

  // Unlinking the only way in is refused, unless a password is being set.
  assert.ok(unlinkProblem(accounts, new Set(['i1']), false, false))
  assert.equal(unlinkProblem(accounts, new Set(['i1']), false, true), null)
  assert.equal(unlinkProblem(accounts, new Set(['i1']), true, false), null)
}

// Passwords: none typed is fine; otherwise checked before anything is sent.
{
  assert.equal(passwordProblem(noPasswords, true), null)
  const p = { current: '', next: 'longenough', again: 'longenough' }
  assert.equal(passwordProblem(p, true)?.field, 'current')
  assert.equal(passwordProblem(p, false), null)
  assert.equal(
    passwordProblem({ ...p, next: 'short', again: 'short' }, false)?.field,
    'next',
  )
  assert.equal(
    passwordProblem({ ...p, again: 'different' }, false)?.field,
    'again',
  )
}

// Standard mode (ADR-155): a new line says it is saved by itself, and an
// undo laid over what was saved gives a link revoked since a new id.
{
  assert.equal(whenText(newJoinRow('n')), ':w 儲存後產生')
  assert.equal(whenText(newJoinRow('n'), true), '儲存後產生')
  const email = rowFromEmail({
    id: 'e',
    email: 'a@b.c',
    note: '',
    createdBy: 'ADMIN',
    createdAt: '2026-11-01T00:00:00Z',
  })
  assert.match(whenText(email, true), /核准$/)

  const before = userRows(users, [link('old')])
  // The link was revoked and saved: the page now has no such line.
  const now = userRows(users, [])
  let n = 0
  const back = rebaseUserLines(before, now, () => `fresh${++n}`)
  assert.deepEqual(
    back.map((r) => [r.id, r.base === null]),
    [
      ['me', false],
      ['ming', false],
      ['fresh1', true],
    ],
  )
  // A role changed and saved since, undone: the saved copy is the base.
  const promoted = userRows(
    [users[0], { ...users[1], role: 'admin' as const }],
    [],
  )
  const undone = rebaseUserLines(userRows(users, []), promoted, () => 'x')
  assert.equal(undone[1].role, 'member')
  assert.equal(userStatus(undone[1]), 'changed')
  // A link added and saved since, undone: it is marked to be revoked.
  const added = userRows(users, [link('new')])
  const gone = rebaseUserLines(userRows(users, []), added, () => 'x')
  assert.deepEqual(
    gone.map((r) => [r.id, r.deleted]),
    [
      ['me', false],
      ['ming', false],
      ['new', true],
    ],
  )
}

// Access tokens (ADR-184): named lines under the caller's own line.
{
  const saved = tokenLines([
    {
      id: 't1',
      name: 'Claude Code',
      createdAt: '2026-12-01T00:00:00Z',
      lastUsedAt: null,
      write: false,
      client: null,
    },
    {
      id: 't2',
      name: '手機',
      createdAt: '2026-12-02T00:00:00Z',
      lastUsedAt: '2026-12-03T00:00:00Z',
      write: true,
      client: null,
    },
    {
      id: 't4',
      name: 'Claude',
      createdAt: '2026-12-04T00:00:00Z',
      lastUsedAt: '2026-12-05T00:00:00Z',
      write: true,
      client: 'claude.ai',
    },
  ])
  const lines = ownLines(new Set(['tokens']), true, [], saved)
  assert.deepEqual(
    lines.map((l) => (l.kind === 'token' ? l.token.id : l.kind)),
    ['group', 'group', 'group', 't1', 't2', 't4'],
  )
  assert.equal(tokenChanged(saved[0]), false)
  assert.equal(isOAuthLine(saved[0]), false)
  assert.equal(isOAuthLine(saved[2]), true)
  assert.equal(
    tokenUsedText(saved[2].base!),
    '2026/12/4 從 claude.ai 連線・上次使用 2026/12/5',
  )
  assert.equal(tokenAccessText(saved[0].write), '只能讀取')
  const fresh = newTokenLine('t3')
  assert.equal(fresh.write, true, 'a new token may write')
  assert.equal(tokenProblem(fresh), '請替權杖取個名稱，例如 Claude Code')
  assert.equal(tokenProblem({ ...fresh, name: 'x'.repeat(201) }) !== null, true)
  const edited = [
    { ...saved[0], name: ' 筆電 ' },
    { ...saved[1], deleted: true },
    { ...saved[2], write: false },
    { ...fresh, name: 'Claude Code' },
  ]
  assert.equal(
    tokenProblem(edited[1]),
    null,
    'a token revoked has no name to check',
  )
  assert.deepEqual(tokenBatch(edited), {
    upserts: [
      { id: 't1', name: '筆電', write: false },
      { id: 't4', name: 'Claude', write: false },
      { id: 't3', name: 'Claude Code', write: true },
    ],
    deletes: ['t2'],
  })
  assert.deepEqual(tokenBatch(saved), { upserts: [], deletes: [] })
  assert.equal(
    mcpCommand('https://f.example', 'fct_abc'),
    'claude mcp add --transport http factual https://f.example/api/mcp --header "Authorization: Bearer fct_abc"',
  )
}

console.log('users: ok')
