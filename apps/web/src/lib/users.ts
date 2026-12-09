import { rebaseLines } from './standard.ts'
import type { Schemas } from './api'

// The users page (ADR-131, ADR-132, ADR-136): the instance's users and its
// open one-time links as one grid, as the 分帳 page has groups and friends
// (ADR-116), saved with :w. Everyone has it: who may manage users sees them
// all and the links, anyone else only their own line. A user's role is
// picked from the list and `x` disables or enables them; `o` adds a join
// link and `:reset` a link that sets a user's password; `dd` revokes a link.
// The caller's own line is their profile: its username and display name
// are typed, and under it fold their password and their sign-in accounts.
// A link can be copied (`yy`, or its button) while it can be used: the
// server keeps its token sealed (ADR-135); it never goes into a draft.
// Whether members may make join links too is `:set invite` (ADR-131); a
// member allowed to sees their own line and the join links they made.
// Emails approved to register by signing in (ADR-133) are lines after the
// links: `:approve <email> <note>` adds one, `dd` removes it. Standard mode
// (ADR-155) saves each change as it is made. Pure, tested with node.

export type UserSummary = Schemas['UserSummary']
export type OpenLink = Schemas['OpenLink']
export type UsersBatch = Schemas['UsersBatch']
export type InstanceRole = Schemas['InstanceRole']
export type InstanceSettings = Schemas['InstanceSettings']

/**
 * What `:set invite` and `:set noinvite` make of the settings (members may
 * make join links, ADR-131), or why not.
 */
export function settingCommand(
  cmd: string,
  settings: InstanceSettings,
  manage: boolean,
): InstanceSettings | string {
  const m = /^set\s+(no)?invite$/.exec(cmd.trim())
  if (!m)
    return `不認得的設定：${cmd.replace(/^set\s*/, '')}（:set invite 或 :set noinvite）`
  if (!manage) return '只有管理員能改這個設定'
  return { ...settings, membersCanInvite: !m[1] }
}

/** The settings line of the page, in words. */
export function settingsText(settings: InstanceSettings): string {
  return settings.membersCanInvite
    ? '一般使用者可以產生邀請連結（:set noinvite 關閉）'
    : '只有管理員能產生邀請連結（:set invite 讓一般使用者也可以）'
}

export type UserRowKind = 'user' | 'join' | 'reset' | 'email'
export type ApprovedEmail = Schemas['ApprovedEmail']

export type UserColumn =
  | 'name'
  | 'detail'
  | 'role'
  | 'login'
  | 'when'
  | 'active'

export const userColumns: Array<UserColumn> = [
  'name',
  'detail',
  'role',
  'login',
  'when',
  'active',
]

export const userLabels: Record<UserColumn, string> = {
  name: '帳號',
  detail: '名稱／備註',
  role: '角色',
  login: '登入方式',
  when: '上次登入／期限',
  active: '啟用',
}

export const roleLabels: Record<InstanceRole, string> = {
  admin: '管理員',
  member: '一般使用者',
}

export interface UserRow {
  /** The user's id, or the link's (chosen here for a new one). */
  id: string
  kind: UserRowKind
  /** The saved user, link or approved email; null for one not saved yet. */
  base: UserSummary | OpenLink | ApprovedEmail | null
  /** A saved link marked to be revoked, or a new one to drop. */
  deleted: boolean
  role: InstanceRole
  active: boolean
  /** A user's username and display name (only the caller's own are edited); an approved email's address. */
  username: string
  displayName: string
  /** A link's note: who it is for. */
  note: string
  /** The user a reset link is for. */
  userId: string | null
}

export type UserRowStatus = 'clean' | 'new' | 'changed' | 'deleted'

export interface UserProblem {
  field: UserColumn | null
  message: string
}

function userOf(row: UserRow): UserSummary | null {
  return row.kind === 'user' && row.base ? (row.base as UserSummary) : null
}

/** Whether a line is a one-time link. */
export function isLink(row: UserRow): boolean {
  return row.kind === 'join' || row.kind === 'reset'
}

function linkOf(row: UserRow): OpenLink | null {
  return isLink(row) && row.base ? (row.base as OpenLink) : null
}

function emailOf(row: UserRow): ApprovedEmail | null {
  return row.kind === 'email' && row.base ? (row.base as ApprovedEmail) : null
}

export function rowFromEmail(e: ApprovedEmail): UserRow {
  return { ...newEmailRow(e.id, e.email, e.note), base: e }
}

export function newEmailRow(id: string, email = '', note = ''): UserRow {
  return { ...newJoinRow(id, note), kind: 'email', username: email }
}

/** What `:approve <email> <note>` adds, or why not. */
export function approveCommand(
  cmd: string,
  manage: boolean,
  id: string,
): UserRow | string {
  if (!manage) return '只有管理員能預先核准 email'
  const [, email = '', note = ''] =
    /^approve(?:\s+(\S+))?(?:\s+(.*))?$/.exec(cmd.trim()) ?? []
  return newEmailRow(id, email.toLowerCase(), note.trim())
}

/** Whether an address looks like an email (the server checks the same). */
export function validEmail(email: string): boolean {
  const at = email.lastIndexOf('@')
  return (
    at > 0 && at < email.length - 1 && email.length <= 254 && !/\s/.test(email)
  )
}

export function rowFromUser(u: UserSummary): UserRow {
  return {
    id: u.id,
    kind: 'user',
    base: u,
    deleted: false,
    role: u.role,
    active: u.active,
    username: u.username,
    displayName: u.displayName,
    note: '',
    userId: null,
  }
}

export function rowFromLink(l: OpenLink): UserRow {
  return {
    id: l.id,
    kind: l.purpose,
    base: l,
    deleted: false,
    role: 'member',
    active: true,
    username: '',
    displayName: '',
    note: l.note,
    userId: l.userId,
  }
}

/** The page's lines: the users, then the links, oldest first. */
export function userRows(
  users: Array<UserSummary>,
  links: Array<OpenLink>,
  emails: Array<ApprovedEmail> = [],
): Array<UserRow> {
  return [
    ...users.map(rowFromUser),
    ...links
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(rowFromLink),
    ...emails
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(rowFromEmail),
  ]
}

export function newJoinRow(id: string, note = ''): UserRow {
  return {
    id,
    kind: 'join',
    base: null,
    deleted: false,
    role: 'member',
    active: true,
    username: '',
    displayName: '',
    note,
    userId: null,
  }
}

export function newResetRow(id: string, userId: string): UserRow {
  return { ...newJoinRow(id), kind: 'reset', userId }
}

export function userStatus(row: UserRow): UserRowStatus {
  if (row.deleted) return 'deleted'
  if (!row.base) return 'new'
  const u = userOf(row)
  if (
    u &&
    (u.role !== row.role ||
      u.active !== row.active ||
      u.username !== row.username ||
      u.displayName !== row.displayName)
  )
    return 'changed'
  return 'clean'
}

/** The caller's new username and display name, or null when unchanged. */
export function profileChange(
  rows: Array<UserRow>,
  me: string,
): { username: string; displayName: string } | null {
  const row = rows.find((r) => r.kind === 'user' && r.id === me)
  const u = row ? userOf(row) : null
  if (!row || !u) return null
  if (u.username === row.username && u.displayName === row.displayName)
    return null
  return { username: row.username, displayName: row.displayName }
}

/** What :w sends to POST /users/batch; settings only when they changed. */
export function toBatch(
  rows: Array<UserRow>,
  settings: InstanceSettings | null = null,
): UsersBatch {
  return {
    settings,
    users: rows
      .filter((r) => {
        const u = userOf(r)
        return u !== null && (u.role !== r.role || u.active !== r.active)
      })
      .map((r) => ({ id: r.id, role: r.role, active: r.active })),
    links: rows
      .filter((r) => isLink(r) && !r.base && !r.deleted)
      .map((r) => ({
        id: r.id,
        purpose: r.kind as 'join' | 'reset',
        userId: r.kind === 'reset' ? r.userId : null,
        note: r.note.trim(),
      })),
    revoke: rows
      .filter((r) => isLink(r) && r.base && r.deleted)
      .map((r) => r.id),
    emails: rows
      .filter((r) => r.kind === 'email' && !r.base && !r.deleted)
      .map((r) => ({
        id: r.id,
        email: r.username.trim(),
        note: r.note.trim(),
      })),
    removeEmails: rows
      .filter((r) => r.kind === 'email' && r.base && r.deleted)
      .map((r) => r.id),
  }
}

/** The user a line is about: the user's own line, or the one a reset link is for. */
export function usernameOf(row: UserRow, rows: Array<UserRow>): string {
  const id = row.kind === 'user' ? row.id : row.userId
  const u = rows.find((r) => r.kind === 'user' && r.id === id)
  return u ? (userOf(u)?.username ?? '') : ''
}

/**
 * Why a cell cannot be edited, or null; `me` is the caller's id, `manage`
 * whether they may manage users.
 */
export function lockedReason(
  row: UserRow,
  column: UserColumn,
  me: string,
  manage = true,
): string | null {
  if (row.deleted) return '這一列已標記作廢，按 u 復原或 dd 取消'
  if (row.kind === 'user') {
    switch (column) {
      case 'role':
        if (row.id === me) return '不能改自己的角色'
        return manage ? null : '只有管理員能改角色'
      case 'active':
        if (row.id === me) return '不能停用自己'
        return manage ? null : '只有管理員能停用使用者'
      case 'name':
      case 'detail':
        return row.id === me ? null : '帳號和名稱只有本人能改'
      default:
        return '這一欄是記錄，不能改'
    }
  }
  if (row.kind === 'email') {
    if (column === 'name' || column === 'detail')
      return row.base ? '核准後不能改；dd 刪掉再加一個' : null
    return '預先核准的 email 只有地址和備註'
  }
  if (column === 'detail')
    return row.base ? '連結建立後不能改備註；作廢再建一個' : null
  return row.kind === 'join' ? '邀請連結只能填備註' : '重設連結沒有可以改的地方'
}

export function userCellText(row: UserRow, column: UserColumn): string {
  switch (column) {
    case 'name':
      return row.kind === 'user' || row.kind === 'email' ? row.username : ''
    case 'detail':
      return row.kind === 'user' ? row.displayName : row.note
    case 'role':
      return row.kind === 'user' ? roleLabels[row.role] : ''
    default:
      return ''
  }
}

/** What a typed cell changes, or why it cannot. */
export function userPatch(
  row: UserRow,
  column: UserColumn,
  text: string,
): UserRow | string {
  const value = text.trim()
  switch (column) {
    case 'role': {
      const role = (Object.keys(roleLabels) as Array<InstanceRole>).find(
        (r) => roleLabels[r] === value || r === value,
      )
      if (!role) return '請從清單選：管理員或一般使用者'
      return { ...row, role }
    }
    case 'name':
      if (row.kind === 'email') {
        if (!validEmail(value)) return '請輸入 email，例如 hua@example.com'
        return { ...row, username: value.toLowerCase() }
      }
      if (!value || [...value].length > 64 || /\s/.test(value))
        return '帳號是 1 到 64 個字，不能有空白'
      return { ...row, username: value }
    case 'detail':
      if (row.kind === 'user') {
        if (!value || [...value].length > 64) return '名稱是 1 到 64 個字'
        return { ...row, displayName: value }
      }
      if ([...value].length > 255) return '備註最多 255 個字'
      return { ...row, note: value }
    default:
      return '這一欄不能直接輸入'
  }
}

/** Why a line cannot be saved, or null. */
export function validateUserRow(
  row: UserRow,
  rows: Array<UserRow>,
): UserProblem | null {
  if (row.deleted || row.base) return null
  if (row.kind === 'email') {
    if (!validEmail(row.username.trim()))
      return { field: 'name', message: '請輸入 email，例如 hua@example.com' }
    const same = rows.find(
      (r) =>
        r.id !== row.id &&
        r.kind === 'email' &&
        !r.deleted &&
        r.username.trim() === row.username.trim(),
    )
    if (same) return { field: 'name', message: '這個 email 已經核准了' }
    return null
  }
  if (row.kind !== 'reset') return null
  const user = rows.find((r) => r.kind === 'user' && r.id === row.userId)
  if (!user) return { field: null, message: '找不到要重設密碼的使用者' }
  return null
}

/** Why `dd` cannot take a line away, or null. */
export function deleteBlocked(row: UserRow): string | null {
  return row.kind === 'user'
    ? '使用者不能刪除；要讓他不能登入就按 x 停用'
    : null
}

/** Where a link leads: /join/<token> or /reset/<token> on this site. */
export function linkUrl(origin: string, row: UserRow, token: string): string {
  return `${origin}/${row.kind === 'reset' ? 'reset' : 'join'}/${token}`
}

/**
 * A line's 期限 or last login, as the cell says it; `standard` mode saves
 * by itself (ADR-155), so a new line says so without :w.
 */
export function whenText(row: UserRow, standard = false): string {
  const user = userOf(row)
  if (user) return user.lastLoginAt ? dateText(user.lastLoginAt) : '還沒登入過'
  const email = emailOf(row)
  const save = standard ? '儲存後' : ':w 儲存後'
  if (email) return `${dateText(email.createdAt)} 核准`
  if (row.kind === 'email') return `${save}核准`
  const link = linkOf(row)
  return link ? `${dateText(link.expiresAt)} 前有效` : `${save}產生`
}

/**
 * An undo or redo step laid over what is saved now (standard mode saves as
 * it goes, ADR-155; `rebaseLines`). A link revoked since, or an approved
 * email removed, comes back as a new one with an id of its own (`newId`):
 * the server keeps a revoked link, so its id is spent, and its token is
 * gone anyway. A user cannot come back that way: users are not deleted.
 */
export function rebaseUserLines(
  target: Array<UserRow>,
  now: Array<UserRow>,
  newId: () => string,
): Array<UserRow> {
  const was = new Map(target.map((r) => [r.id, r]))
  return rebaseLines(target, now).flatMap((r) => {
    if (r.base || !was.get(r.id)?.base) return [r]
    if (r.kind === 'user') return []
    return [{ ...r, id: newId() }]
  })
}

/** How a user logs in, or what a link is. */
export function loginText(row: UserRow): string {
  const user = userOf(row)
  if (row.kind === 'join') return '邀請連結'
  if (row.kind === 'reset') return '重設密碼連結'
  if (row.kind === 'email') return '用第三方帳號登入即註冊'
  if (!user) return ''
  const ways = [
    ...(user.hasPassword ? ['密碼'] : []),
    ...(user.identities > 0 ? [`第三方 ${user.identities}`] : []),
  ]
  return ways.join('、') || '—'
}

function dateText(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

// ---------- the caller's own line: password and sign-in accounts

export type LinkedIdentity = Schemas['LinkedIdentity']
export type LoginProvider = Schemas['LoginProvider']

export type PasswordField = 'current' | 'next' | 'again'

export interface Passwords {
  current: string
  next: string
  again: string
}

export const noPasswords: Passwords = { current: '', next: '', again: '' }

export const passwordLabels: Record<PasswordField, string> = {
  current: '目前的密碼',
  next: '新密碼',
  again: '再輸入一次',
}

export type OwnGroup = 'password' | 'accounts' | 'tokens'

/** A sign-in account line: an enabled provider, and the identity linked there if any. */
export interface AccountLine {
  code: string
  name: string
  icon: string
  /** Not offered any more (disabled), but still linked. */
  disabled: boolean
  identity: LinkedIdentity | null
}

/** A line under the caller's own line. */
export type OwnLine =
  | { kind: 'group'; group: OwnGroup }
  | { kind: 'password'; field: PasswordField }
  | { kind: 'account'; account: AccountLine }
  | { kind: 'token'; token: TokenLine }

/** Every provider offered, then the identities whose provider is not. */
export function accountLines(
  providers: Array<LoginProvider>,
  identities: Array<LinkedIdentity>,
): Array<AccountLine> {
  return [
    ...providers.map((p) => ({
      code: p.code,
      name: p.name,
      icon: p.icon,
      disabled: false,
      identity: identities.find((i) => i.providerCode === p.code) ?? null,
    })),
    ...identities
      .filter((i) => !providers.some((p) => p.code === i.providerCode))
      .map((i) => ({
        code: i.providerCode,
        name: i.providerName,
        icon: i.providerIcon,
        disabled: true,
        identity: i,
      })),
  ]
}

/** The lines under the caller's own line, with the groups open as they are. */
export function ownLines(
  open: ReadonlySet<OwnGroup>,
  hasPassword: boolean,
  accounts: Array<AccountLine>,
  tokens: Array<TokenLine> = [],
): Array<OwnLine> {
  const out: Array<OwnLine> = [{ kind: 'group', group: 'password' }]
  if (open.has('password'))
    for (const field of ['current', 'next', 'again'] as const)
      if (field !== 'current' || hasPassword)
        out.push({ kind: 'password', field })
  out.push({ kind: 'group', group: 'accounts' })
  if (open.has('accounts'))
    for (const account of accounts) out.push({ kind: 'account', account })
  out.push({ kind: 'group', group: 'tokens' })
  if (open.has('tokens'))
    for (const token of tokens) out.push({ kind: 'token', token })
  return out
}

/** The group an own line belongs to. */
export function groupOf(line: OwnLine): OwnGroup {
  if (line.kind === 'group') return line.group
  if (line.kind === 'password') return 'password'
  return line.kind === 'token' ? 'tokens' : 'accounts'
}

// ---------- personal access tokens (ADR-184)

export type AccessToken = Schemas['AccessToken']
export type AccessTokenBatch = Schemas['AccessTokenBatch']

/**
 * A personal access token for the Claude connector, or an OAuth
 * authorization (ADR-186), as a line under the caller's own line: its name
 * is typed, `x` lets it write or only read (ADR-185), `dd` revokes it at :w
 * (a new one simply goes). A new token itself is shown once, after the
 * save that made it, and never goes into a draft; an authorization is only
 * made by connecting from the client.
 */
export interface TokenLine {
  /** The token's id (chosen here for a new one). */
  id: string
  name: string
  /** May record transactions, allocate and add shared expenses. */
  write: boolean
  /** The saved token; null for one not saved yet. */
  base: AccessToken | null
  /** A saved token marked to be revoked. */
  deleted: boolean
}

export function tokenLines(saved: Array<AccessToken>): Array<TokenLine> {
  return saved.map((t) => ({
    id: t.id,
    name: t.name,
    write: t.write,
    base: t,
    deleted: false,
  }))
}

/** A new token: allowed to write, which is what it is usually made for. */
export function newTokenLine(id: string): TokenLine {
  return { id, name: '', write: true, base: null, deleted: false }
}

/** Whether the line is an OAuth authorization rather than a personal token. */
export function isOAuthLine(line: TokenLine): boolean {
  return line.base?.client != null
}

/** Whether :w has something to send for the line. */
export function tokenChanged(line: TokenLine): boolean {
  return (
    !line.base ||
    line.deleted ||
    line.name.trim() !== line.base.name ||
    line.write !== line.base.write
  )
}

/** Why the line cannot be saved, or null. */
export function tokenProblem(line: TokenLine): string | null {
  if (line.deleted) return null
  const name = line.name.trim()
  if (!name) return '請替權杖取個名稱，例如 Claude Code'
  if ([...name].length > 200) return '名稱太長了（最多 200 個字）'
  return null
}

/** What :w sends for the lines changed. */
export function tokenBatch(lines: Array<TokenLine>): AccessTokenBatch {
  return {
    upserts: lines
      .filter((l) => !l.deleted && tokenChanged(l))
      .map((l) => ({ id: l.id, name: l.name.trim(), write: l.write })),
    deletes: lines.filter((l) => l.deleted && l.base).map((l) => l.id),
  }
}

/** The Claude Code command that adds this instance as a connector with a token. */
export function mcpCommand(origin: string, token: string): string {
  return `claude mcp add --transport http factual ${origin}/api/mcp --header "Authorization: Bearer ${token}"`
}

/** When a saved token was made and last used, in words. */
export function tokenUsedText(t: AccessToken): string {
  const made = t.client
    ? `${dateText(t.createdAt)} 從 ${t.client} 連線`
    : `${dateText(t.createdAt)} 建立`
  return `${made}・${t.lastUsedAt ? `上次使用 ${dateText(t.lastUsedAt)}` : '還沒用過'}`
}

/** What a token may do, in words. */
export function tokenAccessText(write: boolean): string {
  return write ? '可以記帳' : '只能讀取'
}

/** Why the passwords typed cannot be sent, and which field; null when fine or none typed. */
export function passwordProblem(
  p: Passwords,
  hasPassword: boolean,
): { field: PasswordField; message: string } | null {
  if (!p.current && !p.next && !p.again) return null
  if (hasPassword && !p.current)
    return { field: 'current', message: '請輸入目前的密碼' }
  if (p.next.length < 8)
    return { field: 'next', message: '新密碼至少 8 個字元' }
  if (p.next.length > 256) return { field: 'next', message: '新密碼太長了' }
  if (p.next !== p.again)
    return { field: 'again', message: '兩次輸入的新密碼不一樣' }
  return null
}

/**
 * Why the accounts marked cannot be unlinked: the caller would have no way
 * left to log in (with no password, and none being set).
 */
export function unlinkProblem(
  accounts: Array<AccountLine>,
  unlink: ReadonlySet<string>,
  hasPassword: boolean,
  settingPassword: boolean,
): string | null {
  if (unlink.size === 0 || hasPassword || settingPassword) return null
  const left = accounts.filter(
    (a) => a.identity && !a.disabled && !unlink.has(a.identity.id),
  )
  return left.length === 0
    ? '這是你唯一的登入方式：先設定密碼，或留下一個第三方帳號'
    : null
}

// ---------- problems from the server

export function userProblemColumn(field: string): UserColumn | null {
  if (field === 'note') return 'detail'
  return (userColumns as Array<string>).includes(field)
    ? (field as UserColumn)
    : null
}

export const userProblemMessages: Record<string, string> = {
  not_found: '找不到，可能已在別處刪除',
  duplicate_id: '這一列重複出現',
  invalid_email: '請輸入 email，例如 hua@example.com',
  email_approved: '這個 email 已經核准了',
  forbidden: '只有管理員能做這件事',
  name_required: '請替權杖取個名稱，例如 Claude Code',
  name_too_long: '名稱太長了（最多 200 個字）',
}
