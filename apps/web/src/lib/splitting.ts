import { formatAmount } from './money.ts'
import type { Schemas } from './api'
import type { Friend, Group } from './split.ts'
import type { TreeGuide } from './tree.ts'

// The 分帳 page (ADR-116): the user's groups and friends as one grid, saved
// with :w through POST /splitting/batch. Groups come first, then friends,
// each by name; a group's members are picked as chips, typing to find a
// friend or to add a new one (ADR-120), from the friend
// lines (new ones included). A placeholder friend can be sent a link to
// register as themselves (ADR-132): `:invite` makes one when the line is
// saved and copies an open one, `:uninvite` revokes it. A registered user is asked
// by their username: a new friend line named `@username` sends a request
// on :w (ADR-139); requests sent and received are lines after the friends,
// `:accept` accepting one received and `dd` declining (or withdrawing) one.
// A group's admin, or anyone for a friend, can share the splitting
// read-only (ADR-134): `:share` makes a link on :w (or copies the open
// one), `:unshare` revokes it. The 帳本 column says which budget the
// user's side with a friend or in a group is recorded in (ADR-129), picked
// from the budgets they can write in of the right currency; moving one with
// transactions opens its account there with the net position. A
// placeholder's 設定為 cell says who it really is (M16, ADR-153): `@username`
// of a registered user, or another placeholder of the caller's picked from
// the list; saving it (after a confirmation, since what moves stays moved)
// moves its expenses as the target's side allows. People start in groups
// (ADR-193): a name added to a group is a person (a line of kind `person`,
// not shown among the friends) who is only a member there; a group's line
// unfolds (za) into a line per member, whose 類型 says 成員 or 朋友 and
// turns one into the other: the same person, never a copy. Pure, tested
// with node.

export type SplittingBatch = Schemas['SplittingBatch']

export type PartyKind = 'group' | 'friend' | 'person' | 'request'

export type GroupMember = Schemas['GroupMember']

export type FriendRequest = Schemas['FriendRequest']
export type GroupInvite = Schemas['GroupInvite']

export type PartyColumn =
  | 'name'
  | 'kind'
  | 'members'
  | 'budget'
  | 'count'
  | 'balance'
  | 'archived'
  | 'edit'
  | 'invite'
  | 'becomes'
  | 'share'

export const partyColumns: Array<PartyColumn> = [
  'name',
  'kind',
  'members',
  'budget',
  'count',
  'balance',
  'archived',
  'edit',
  'invite',
  'becomes',
  'share',
]

export const partyLabels: Record<PartyColumn, string> = {
  name: '名稱',
  kind: '類型',
  members: '成員',
  budget: '帳本',
  count: '筆數',
  balance: '往來',
  archived: '封存',
  edit: '可修改',
  invite: '邀請',
  becomes: '設定為',
  share: '分享',
}

export const kindLabels: Record<PartyKind, string> = {
  group: '群組',
  friend: '朋友',
  person: '成員',
  request: '邀請',
}

/** The kinds a new line can be (requests come from typing `@username`). */
export const newKinds: Array<PartyKind> = ['group', 'friend']

/** What a member line's 類型 can be (ADR-193): only a group member, or also a friend. */
export const memberKinds: Array<PartyKind> = ['person', 'friend']

export interface PartyRow {
  /** The friend's user id or the group's id (a request's: the other user's); chosen here for new lines. */
  id: string
  kind: PartyKind
  /**
   * The saved friend, group, open friend request or group invite, or the
   * group member a person was (ADR-193); null for a line never saved.
   */
  base: Friend | Group | FriendRequest | GroupInvite | GroupMember | null
  deleted: boolean
  name: string
  /** A group's members besides the caller, by friend id. */
  members: Array<string>
  archived: boolean
  /** A claim link to make (`new`, keyed by the id chosen here) or to revoke. */
  invite: InviteMark | null
  /** A request received, marked to be accepted on :w. */
  accepted: boolean
  /** A share link to make (`new`) or to revoke (ADR-134). */
  share: InviteMark | null
  /** The budget the caller's side is recorded in (ADR-129); null for their default budget. */
  budgetId: string | null
  /** A friend may change the expenses the caller recorded (ADR-128). */
  allowEdits: boolean
  /** Who may change a group's expenses (ADR-128). */
  editPolicy: EditPolicy
  /** Who a placeholder really is (ADR-153): a registered user or another placeholder. */
  becomes: Becomes | null
}

/** The 設定為 of a placeholder: a registered user by username, or another placeholder of the caller's. */
export type Becomes = { username: string } | { placeholderId: string }

export type PlaceholderTarget = Schemas['PlaceholderTarget']
export type PlaceholderReplaced = Schemas['PlaceholderReplaced']

export type EditPolicy = Schemas['EditPolicy']

export const policyLabels: Record<EditPolicy, string> = {
  recorder: '記錄者',
  recorder_admin: '記錄者和管理者',
  members: '所有成員',
}

export type BudgetChoice = Pick<
  Schemas['Budget'],
  'id' | 'name' | 'currency' | 'role' | 'isDefault'
>

export interface InviteMark {
  /** A new link's id, or the open link's to revoke. */
  id: string
  action: 'new' | 'revoke'
}

export type ClaimInvite = Schemas['ClaimInvite']
export type ShareLink = Schemas['ShareLink']

export type PartyStatus = 'clean' | 'new' | 'changed' | 'deleted'

export interface PartyProblem {
  field: PartyColumn | null
  message: string
}

/** A person of the caller's groups who is not their friend (ADR-193). */
export function rowFromPerson(m: GroupMember): PartyRow {
  return {
    id: m.userId,
    kind: 'person',
    base: m,
    deleted: false,
    name: m.displayName,
    members: [],
    archived: false,
    invite: null,
    accepted: false,
    share: null,
    budgetId: null,
    allowEdits: false,
    editPolicy: 'recorder',
    becomes: becomesOf(m.becomes),
  }
}

export function rowFromFriend(f: Friend): PartyRow {
  return {
    id: f.id,
    kind: 'friend',
    base: f,
    deleted: false,
    name: f.displayName,
    members: [],
    archived: false,
    invite: null,
    accepted: false,
    share: null,
    budgetId: f.budgetId,
    allowEdits: f.iAllow,
    editPolicy: 'recorder',
    becomes: becomesOf(f.becomes),
  }
}

/** A saved setting as the line holds it. */
export function becomesOf(
  t: PlaceholderTarget | null | undefined,
): Becomes | null {
  if (!t) return null
  return t.placeholder ? { placeholderId: t.userId } : { username: t.username }
}

export function rowFromGroup(g: Group, me: string): PartyRow {
  return {
    id: g.id,
    kind: 'group',
    base: g,
    deleted: false,
    name: g.name,
    members: g.members.filter((m) => m.userId !== me).map((m) => m.userId),
    archived: g.archived,
    invite: null,
    accepted: false,
    share: null,
    budgetId: g.budgetId,
    allowEdits: false,
    editPolicy: g.editPolicy,
    becomes: null,
  }
}

export function rowFromRequest(r: FriendRequest): PartyRow {
  return {
    id: r.userId,
    kind: 'request',
    base: r,
    deleted: false,
    name: r.displayName,
    members: [],
    archived: false,
    invite: null,
    accepted: false,
    share: null,
    budgetId: null,
    allowEdits: false,
    editPolicy: 'recorder',
    becomes: null,
  }
}

/** A group the caller is invited to (M15): accepted with :accept, into the budget of its 帳本 cell. */
export function rowFromGroupInvite(g: GroupInvite): PartyRow {
  return {
    id: g.groupId,
    kind: 'request',
    base: g,
    deleted: false,
    name: g.name,
    members: [],
    archived: false,
    invite: null,
    accepted: false,
    share: null,
    budgetId: null,
    allowEdits: false,
    editPolicy: 'recorder',
    becomes: null,
  }
}

/**
 * The page's rows: groups (active first), then friends, then open friend
 * requests and group invites, then the people of the groups who are not
 * friends (ADR-193), once each, shown only as members of their groups.
 */
export function partyRows(
  groups: Array<Group>,
  friends: Array<Friend>,
  me: string,
  requests: Array<FriendRequest> = [],
  invites: Array<GroupInvite> = [],
): Array<PartyRow> {
  const known = new Set(friends.map((f) => f.id))
  const people: Array<PartyRow> = []
  for (const g of groups)
    for (const m of g.members) {
      if (m.userId === me || known.has(m.userId)) continue
      known.add(m.userId)
      people.push(rowFromPerson(m))
    }
  return [
    ...groups.map((g) => rowFromGroup(g, me)),
    ...friends.map(rowFromFriend),
    ...requests.map(rowFromRequest),
    ...invites.map(rowFromGroupInvite),
    ...people,
  ]
}

// ---------- member lines (ADR-193)

/** Which group's member a member line is: the group's id and the person's. */
export interface MemberRef {
  group: string
  user: string
}

/**
 * A line of the grid: a row, or a member line under an unfolded group, which
 * shows the person's row (friend or person) under an id of its own.
 */
export type PartyLine = PartyRow & { ref?: MemberRef }

export function memberLineId(group: string, user: string): string {
  return `${group}/${user}`
}

/** The row a line's id stands for: a member line's person, else the line itself. */
export function rowIdOf(id: string): string {
  const at = id.indexOf('/')
  return at < 0 ? id : id.slice(at + 1)
}

/**
 * The lines the grid shows: the rows but the people (who are members, not
 * lines of their own), each unfolded group followed by a line per member
 * besides the caller, in the order of its 成員 cell.
 */
export function visibleLines(
  rows: Array<PartyRow>,
  open: ReadonlySet<string>,
): Array<PartyLine> {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const out: Array<PartyLine> = []
  for (const r of rows) {
    if (r.kind === 'person') continue
    out.push(r)
    if (r.kind !== 'group' || !open.has(r.id)) continue
    for (const id of r.members) {
      const p = byId.get(id)
      if (p)
        out.push({
          ...p,
          id: memberLineId(r.id, id),
          ref: { group: r.id, user: id },
        })
    }
  }
  return out
}

/**
 * The tree lines tying an unfolded group's member lines to it, as the
 * budget page ties subcategories to a shared budget: from the group's
 * arrow down, a branch to each member, the last one ending there.
 */
export function memberGuides(lines: Array<PartyLine>): Array<Array<TreeGuide>> {
  return lines.map((l, i) => {
    const next = lines.at(i + 1)
    if (l.ref) {
      const more = next?.ref?.group === l.ref.group
      return [{ depth: 1, kind: more ? 'tee' : 'end' }]
    }
    return next?.ref?.group === l.id ? [{ depth: 1, kind: 'start' }] : []
  })
}

/** A member's balance in a group (what the group owes them); 0 for one not saved there. */
export function memberBalance(rows: Array<PartyRow>, ref: MemberRef): number {
  const g = rows.find((r) => r.id === ref.group)
  const m = g && groupOf(g)?.members.find((x) => x.userId === ref.user)
  return m ? m.balance : 0
}

/** The groups a person is in, as the rows have them now. */
export function groupsOf(rows: Array<PartyRow>, id: string): Array<PartyRow> {
  return rows.filter(
    (r) => r.kind === 'group' && !r.deleted && r.members.includes(id),
  )
}

export function newPartyRow(id: string, kind: PartyKind): PartyRow {
  return {
    id,
    kind,
    base: null,
    deleted: false,
    name: '',
    members: [],
    archived: false,
    invite: null,
    accepted: false,
    share: null,
    budgetId: null,
    allowEdits: false,
    editPolicy: 'recorder',
    becomes: null,
  }
}

/**
 * A new line with nothing typed or picked in it: `:w` leaves it out rather
 * than refuse it for its missing name (ADR-166).
 */
export function isBlankNewParty(row: PartyRow): boolean {
  return (
    !row.base &&
    !row.name.trim() &&
    row.members.length === 0 &&
    !row.archived &&
    !row.invite &&
    !row.share &&
    row.budgetId === null &&
    !row.becomes
  )
}

/** Where a new line of a kind goes: after the last line of that kind. */
export function insertIndex(
  rows: Array<PartyRow>,
  kind: PartyKind,
  at: number,
): number {
  const first = rows.findIndex((r) => r.kind === kind)
  const last = rows.findLastIndex((r) => r.kind === kind)
  if (first < 0) {
    if (kind === 'group') return 0
    const request = rows.findIndex((r) => r.kind === 'request')
    return kind === 'friend' && request >= 0 ? request : rows.length
  }
  return Math.max(first, Math.min(at, last + 1))
}

/** Moves a line to the end of its kind's lines (after its kind changed). */
export function placeByKind(
  rows: Array<PartyRow>,
  id: string,
): Array<PartyRow> {
  const row = rows.find((r) => r.id === id)
  if (!row) return rows
  const rest = rows.filter((r) => r.id !== id)
  return rest.toSpliced(insertIndex(rest, row.kind, rest.length), 0, row)
}

function friendOf(row: PartyRow): Friend | null {
  return row.base && row.kind === 'friend' && 'iAllow' in row.base
    ? row.base
    : null
}

function groupOf(row: PartyRow): Group | null {
  return row.base && row.kind === 'group' && 'members' in row.base
    ? row.base
    : null
}

/** The group member a person (or a friend made from one) was saved as. */
function personOf(row: PartyRow): GroupMember | null {
  return row.base && 'role' in row.base && 'paid' in row.base ? row.base : null
}

/** The saved friend a row was, whatever it is now (a friend turned into a member). */
function savedFriend(row: PartyRow): Friend | null {
  return row.base && 'iAllow' in row.base ? row.base : null
}

/** A person or friend line: someone, not a group or a request. */
export function isPerson(row: PartyRow): boolean {
  return row.kind === 'friend' || row.kind === 'person'
}

/**
 * A placeholder the caller added (or adds here): theirs to rename, invite
 * and set to who they are (ADR-193). Someone befriended from a group of
 * theirs is someone else's.
 */
export function mine(row: PartyRow): boolean {
  if (!row.base) return isPerson(row) && askedUsername(row) === null
  const f = savedFriend(row)
  if (f) return f.mine
  return personOf(row)?.mine ?? false
}

/** The open friend request a line is, or null. */
export function requestOf(row: PartyRow): FriendRequest | null {
  return row.base && row.kind === 'request' && 'incoming' in row.base
    ? row.base
    : null
}

/** The group invite a line is, or null. */
export function groupInviteOf(row: PartyRow): GroupInvite | null {
  return row.base && row.kind === 'request' && 'groupId' in row.base
    ? row.base
    : null
}

/** The username a new friend line asks (named `@username`), or null. */
export function askedUsername(row: PartyRow): string | null {
  if (row.base || row.kind !== 'friend') return null
  const name = row.name.trim()
  return name.startsWith('@') ? name.slice(1).trim() : null
}

/** A saved friend or person with an account of their own (not renamed here). */
export function registered(row: PartyRow): boolean {
  return (savedFriend(row) ?? personOf(row))?.placeholder === false
}

/** The kind a saved person or friend line had (ADR-193: one becomes the other). */
function savedKind(row: PartyRow): PartyKind {
  if (savedFriend(row)) return 'friend'
  if (personOf(row)) return 'person'
  return row.kind
}

export function expenseCount(row: PartyRow): number {
  return (
    (friendOf(row) ?? groupOf(row) ?? groupInviteOf(row))?.expenseCount ?? 0
  )
}

export function balanceOf(row: PartyRow): number {
  return (friendOf(row) ?? groupOf(row))?.balance ?? 0
}

function inputOf(row: PartyRow): string {
  return JSON.stringify(
    isPerson(row)
      ? {
          kind: row.kind,
          name: row.name.trim(),
          invite: row.invite,
          share: row.share,
          budgetId: row.budgetId,
          allowEdits: row.allowEdits,
          becomes: row.becomes,
        }
      : {
          name: row.name.trim(),
          members: row.members.toSorted(),
          archived: row.archived,
          share: row.share,
          budgetId: row.budgetId,
          editPolicy: row.editPolicy,
        },
  )
}

export function partyStatus(row: PartyRow, me: string): PartyStatus {
  if (row.deleted) return 'deleted'
  if (!row.base) return 'new'
  if (row.kind === 'request') return row.accepted ? 'changed' : 'clean'
  const f = savedFriend(row)
  const p = personOf(row)
  const g = groupOf(row)
  const saved = f
    ? rowFromFriend(f)
    : p
      ? rowFromPerson(p)
      : g
        ? rowFromGroup(g, me)
        : null
  if (!saved) return 'changed'
  return inputOf(row) === inputOf(saved) ? 'clean' : 'changed'
}

/** What :w sends: the lines that changed, deleted ones by id. */
export function toBatch(rows: Array<PartyRow>, me: string): SplittingBatch {
  const changed = rows.filter((r) => {
    const s = partyStatus(r, me)
    return s === 'new' || s === 'changed'
  })
  return {
    // A friend line whose link alone changed is not sent as a friend; a
    // person is sent new, renamed, or made a friend or only a member
    // (ADR-193).
    friends: changed
      .filter(
        (r) =>
          isPerson(r) &&
          askedUsername(r) === null &&
          (!r.base ||
            r.name.trim() !==
              (savedFriend(r)?.displayName ?? personOf(r)?.displayName) ||
            r.kind !== savedKind(r)),
      )
      .map((r) => ({
        id: r.id,
        displayName: r.name.trim(),
        friend: r.kind === 'friend',
      })),
    groups: changed
      .filter((r) => r.kind === 'group')
      .map((r) => ({
        id: r.id,
        name: r.name.trim(),
        members: r.members,
        archived: r.archived,
      })),
    deleteFriends: rows
      .filter((r) => r.deleted && savedFriend(r) !== null)
      .map((r) => r.id),
    deleteGroups: rows
      .filter((r) => r.deleted && r.base && r.kind === 'group')
      .map((r) => r.id),
    invites: rows
      .filter((r) => !r.deleted && r.invite?.action === 'new')
      .map((r) => ({ id: r.invite?.id ?? '', friendId: r.id })),
    revokeInvites: rows
      .filter((r) => !r.deleted && r.invite?.action === 'revoke')
      .map((r) => r.invite?.id ?? ''),
    requests: rows
      .filter((r) => !r.deleted && askedUsername(r) !== null)
      .map((r) => ({ id: r.id, username: askedUsername(r) ?? '' })),
    acceptRequests: rows
      .filter((r) => r.kind === 'request' && r.accepted && !r.deleted)
      .map((r) => r.id),
    declineRequests: rows
      .filter((r) => r.kind === 'request' && r.deleted)
      .map((r) => r.id),
    shares: rows
      .filter((r) => !r.deleted && r.share?.action === 'new')
      .map((r) => ({ id: r.share?.id ?? '', partyId: r.id })),
    revokeShares: rows
      .filter((r) => !r.deleted && r.share?.action === 'revoke')
      .map((r) => r.share?.id ?? ''),
    budgets: rows
      .filter(
        (r) =>
          !r.deleted &&
          r.kind !== 'person' &&
          (r.kind !== 'request' || (groupInviteOf(r) !== null && r.accepted)) &&
          askedUsername(r) === null &&
          r.budgetId !== savedBudget(r),
      )
      .map((r) => ({ partyId: r.id, budgetId: r.budgetId })),
    editRules: rows
      .filter((r) => !r.deleted && editRuleChanged(r))
      .map((r) =>
        r.kind === 'group'
          ? { partyId: r.id, allow: null, policy: r.editPolicy }
          : { partyId: r.id, allow: r.allowEdits, policy: null },
      ),
    merges: rows
      .filter((r) => !r.deleted && becomesChanged(r))
      .map((r) => ({
        friendId: r.id,
        username:
          r.becomes && 'username' in r.becomes ? r.becomes.username : null,
        placeholderId:
          r.becomes && 'placeholderId' in r.becomes
            ? r.becomes.placeholderId
            : null,
      })),
  }
}

/**
 * The number of changes a batch carries; 0 is nothing to save. Every part
 * counts: a friend whose 帳本 or 可修改 alone changed is in `budgets` or
 * `editRules` only.
 */
export function batchSize(body: SplittingBatch): number {
  return (
    body.requests.length +
    body.acceptRequests.length +
    body.declineRequests.length +
    body.friends.length +
    body.groups.length +
    body.deleteFriends.length +
    body.deleteGroups.length +
    body.invites.length +
    body.revokeInvites.length +
    body.shares.length +
    body.revokeShares.length +
    body.budgets.length +
    body.editRules.length +
    body.merges.length
  )
}

// ---------- who a placeholder really is (ADR-153)

function sameBecomes(a: Becomes | null, b: Becomes | null): boolean {
  if (!a || !b) return a === b
  if ('username' in a && 'username' in b)
    return a.username.toLowerCase() === b.username.toLowerCase()
  if ('placeholderId' in a && 'placeholderId' in b)
    return a.placeholderId === b.placeholderId
  return false
}

/** What a saved placeholder, friend or person, is set to (ADR-153). */
function savedTarget(row: PartyRow): PlaceholderTarget | null {
  return (savedFriend(row) ?? personOf(row))?.becomes ?? null
}

function becomesChanged(row: PartyRow): boolean {
  if (!row.base || !isPerson(row) || registered(row) || !mine(row)) return false
  return !sameBecomes(row.becomes, becomesOf(savedTarget(row)))
}

/** Why a line has no 設定為, or null. */
export function becomesBlocked(row: PartyRow): string | null {
  if (row.deleted) return '這一列已標記刪除'
  if (!isPerson(row) || askedUsername(row) !== null)
    return '只有你新增的、還沒有帳號的朋友能設定為誰'
  if (registered(row)) return `${row.name} 已經有自己的帳號了`
  if (!row.base) return '先 :w 儲存這位朋友，再設定他是誰'
  if (!mine(row)) return `${row.name} 是別人新增的，由他設定是誰`
  return null
}

/** The other placeholders a line can be set to: the caller's saved ones, friends or members. */
export function becomesChoices(
  row: PartyRow,
  rows: Array<PartyRow>,
): Array<PartyRow> {
  return rows.filter(
    (r) =>
      r.id !== row.id &&
      isPerson(r) &&
      r.base !== null &&
      !r.deleted &&
      !registered(r) &&
      mine(r) &&
      askedUsername(r) === null &&
      r.becomes === null,
  )
}

/** The 設定為 cell's text: `@username`, the other placeholder's name, or nothing. */
export function becomesText(row: PartyRow, rows: Array<PartyRow>): string {
  if (
    !isPerson(row) ||
    askedUsername(row) !== null ||
    registered(row) ||
    (row.base && !mine(row))
  )
    return '—'
  const b = row.becomes
  if (!b) return ''
  if ('username' in b) return `@${b.username}`
  return (
    rows.find((r) => r.id === b.placeholderId)?.name ??
    savedTarget(row)?.displayName ??
    '?'
  )
}

/** What the 設定為 cell's tooltip says: what waits, or what saving does. */
export function becomesHint(row: PartyRow, rows: Array<PartyRow>): string {
  if (!isPerson(row) || registered(row) || askedUsername(row) !== null)
    return ''
  if (!row.base) return '先 :w 儲存這位朋友，再設定他是誰'
  if (!mine(row)) return `${row.name} 是別人新增的，由他設定是誰`
  const target = becomesText(row, rows)
  if (becomesChanged(row))
    return row.becomes
      ? `:w 儲存後「${row.name}」的分帳移給 ${target}：還不是朋友就先送朋友邀請，群組裡的位置在對方加入群組後移過去；移過去的不能復原`
      : ':w 儲存後取消設定，還沒移過去的留在這裡'
  const saved = savedTarget(row)
  if (!saved)
    return '這位朋友其實是已經註冊的人？輸入 @帳號；或從清單選你的另一位朋友，把兩位合成一位'
  const waiting: Array<string> = []
  if (saved.waitingFriend) waiting.push('接受朋友邀請')
  if (saved.waitingGroups.length > 0)
    waiting.push(
      `接受${saved.waitingGroups.map((g) => `「${g}」`).join('、')}的群組邀請`,
    )
  return waiting.length > 0
    ? `等 ${target} ${waiting.join('、')}，那部分的分帳才會移過去；清空這一格取消`
    : `已設定為 ${target}`
}

/** What a typed 設定為 changes: `@username`, a placeholder's name, or empty to drop it; or why not. */
export function becomesPatch(
  row: PartyRow,
  text: string,
  rows: Array<PartyRow>,
): Partial<PartyRow> | string {
  const value = text.trim()
  if (!value) return { becomes: null }
  if (value.startsWith('@')) {
    const username = value.slice(1).trim()
    if (!username) return '@ 後面接對方的帳號'
    if (/\s/.test(username)) return '帳號不能有空白'
    return { becomes: { username } }
  }
  const other = becomesChoices(row, rows).find((r) => r.name.trim() === value)
  if (!other) return '輸入 @帳號，或從清單選你的另一位朋友'
  return { becomes: { placeholderId: other.id } }
}

/** The settings :w would save, in words, for the confirmation (`小明 → @ming`). */
export function pendingMerges(rows: Array<PartyRow>): Array<string> {
  return mergesOf(rows).map((m) => m.text)
}

/** The settings saving would send, by line, in words (`小明 → @ming`). */
export function mergesOf(
  rows: Array<PartyRow>,
): Array<{ id: string; text: string }> {
  return rows
    .filter((r) => !r.deleted && r.becomes !== null && becomesChanged(r))
    .map((r) => ({ id: r.id, text: `${r.name} → ${becomesText(r, rows)}` }))
}

/** The 設定為 a line has saved (to take back a setting not confirmed). */
export function savedBecomes(row: PartyRow): Becomes | null {
  return becomesOf(savedTarget(row))
}

// ---------- who may change expenses (ADR-128)

function editRuleChanged(row: PartyRow): boolean {
  if (row.kind === 'group')
    return row.editPolicy !== (groupOf(row)?.editPolicy ?? 'recorder')
  if (row.kind !== 'friend' || askedUsername(row) !== null) return false
  return row.allowEdits !== (friendOf(row)?.iAllow ?? false)
}

/** Why the 可修改 cell cannot change, or null (`me` is the caller). */
export function editBlocked(row: PartyRow, me: string): string | null {
  if (row.deleted) return '這一列已標記刪除'
  if (row.kind === 'request' || askedUsername(row) !== null)
    return '成為朋友或加入群組後才能設定'
  if (row.kind === 'friend')
    return registered(row) ? null : '還沒有帳號的朋友不會修改分帳'
  const g = groupOf(row)
  if (g && !g.members.some((m) => m.userId === me && m.role === 'admin'))
    return '只有群組的管理者能改誰可以修改'
  return null
}

/** The 可修改 cell in words. */
export function editText(row: PartyRow): string {
  if (row.kind === 'group') return policyLabels[row.editPolicy]
  if (row.kind !== 'friend' || askedUsername(row) !== null || !registered(row))
    return '—'
  return row.allowEdits ? '對方可改' : '只有我'
}

/** What the 可修改 cell's tooltip says. */
export function editHint(row: PartyRow): string {
  if (row.kind === 'group')
    return `誰可以修改、刪除群組的分帳：${policyLabels[row.editPolicy]}（管理者按 i 從清單改）`
  if (row.kind !== 'friend' || askedUsername(row) !== null) return ''
  if (!registered(row)) return '還沒有帳號的朋友不會修改分帳'
  return row.allowEdits
    ? `${row.name} 可以修改你記的分帳；i 取消`
    : `只有你能修改你記的分帳；i 讓 ${row.name} 也能改（對方也這樣設，就能互相修改）`
}

/** A group's rule picked by its label, or why not. */
export function editPatch(text: string): Partial<PartyRow> | string {
  const policy = (Object.keys(policyLabels) as Array<EditPolicy>).find(
    (k) => policyLabels[k] === text.trim(),
  )
  if (!policy) return '請從清單選：記錄者、記錄者和管理者或所有成員'
  return { editPolicy: policy }
}

// ---------- the budget a line is recorded in (ADR-129)

/** The budget a saved line is recorded in (null for a new one: the default). */
function savedBudget(row: PartyRow): string | null {
  return (friendOf(row) ?? groupOf(row))?.budgetId ?? null
}

/** The budgets a line can be recorded in: writable, and of a saved group's currency. */
export function budgetOptions(
  row: PartyRow,
  budgets: Array<BudgetChoice>,
): Array<BudgetChoice> {
  const currency = (groupOf(row) ?? groupInviteOf(row))?.currency
  return budgets.filter(
    (b) =>
      (b.role === 'owner' || b.role === 'editor') &&
      (!currency || b.currency === currency),
  )
}

/** The 帳本 cell in words: the budget's name. */
export function budgetText(
  row: PartyRow,
  budgets: Array<BudgetChoice>,
): string {
  if (
    (row.kind === 'request' && !groupInviteOf(row)) ||
    askedUsername(row) !== null
  )
    return '—'
  const b = row.budgetId
    ? budgets.find((x) => x.id === row.budgetId)
    : budgets.find((x) => x.isDefault)
  return b?.name ?? (row.budgetId ? '?' : '')
}

/** The line recorded in the budget of that name, or why not. */
export function budgetPatch(
  row: PartyRow,
  text: string,
  budgets: Array<BudgetChoice>,
): Partial<PartyRow> | string {
  const name = text.trim()
  const b = budgetOptions(row, budgets).find((x) => x.name === name)
  if (!b) {
    const currency = (groupOf(row) ?? groupInviteOf(row))?.currency
    return currency
      ? `請從清單選一個你能記帳、幣別是 ${currency} 的帳本`
      : '請從清單選一個你能記帳的帳本'
  }
  return { budgetId: b.id }
}

// ---------- share links (ADR-134)

/** The open share link saved for a line, or null. */
export function openShare(row: PartyRow): ShareLink | null {
  return (friendOf(row) ?? groupOf(row))?.share ?? null
}

/** Why a line cannot be shared, or null. */
export function shareBlocked(row: PartyRow, me: string): string | null {
  if (row.deleted) return '這一列已標記刪除'
  if (row.kind === 'request') return '朋友邀請還沒有分帳可以分享'
  if (row.kind === 'person')
    return `${row.name} 只是群組的成員；設為朋友後才能分享你們的分帳`
  if (askedUsername(row) !== null) return '對方接受邀請後才能分享'
  const g = groupOf(row)
  if (g && !g.members.some((m) => m.userId === me && m.role === 'admin'))
    return '只有群組的管理者能分享'
  return null
}

/** What `:share` does: `copy` the open link, a new one on :w, or why not. */
export function shareLine(
  row: PartyRow,
  me: string,
  newId: () => string,
): 'copy' | Partial<PartyRow> | string {
  const blocked = shareBlocked(row, me)
  if (blocked) return blocked
  if (row.share?.action === 'new') return '分享連結在儲存（:w）後產生'
  if (openShare(row) && !row.share) return 'copy'
  return { share: { id: newId(), action: 'new' } }
}

/** What `:unshare` does: the link revoked (or the new one dropped), or why not. */
export function unshareLine(row: PartyRow): Partial<PartyRow> | string {
  if (row.share?.action === 'new') return { share: null }
  const open = openShare(row)
  if (!open || row.share) return '沒有分享連結可以作廢'
  return { share: { id: open.id, action: 'revoke' } }
}

/** The page a share link opens. */
export function shareUrl(origin: string, token: string): string {
  return `${origin}/s/${token}`
}

/** The 分享 cell in words. */
export function shareText(row: PartyRow): string {
  if (row.kind === 'request' || askedUsername(row) !== null) return '—'
  if (row.share?.action === 'new') return '儲存後產生連結'
  if (row.share?.action === 'revoke') return '將停止分享'
  return openShare(row) ? '分享中' : ''
}

// ---------- friend requests (ADR-139)

/** What `:accept` does on a line: the request marked accepted (or unmarked), or why not. */
export function acceptLine(row: PartyRow): Partial<PartyRow> | string {
  if (groupInviteOf(row)) {
    if (row.deleted) return '這一列已標記拒絕，按 u 復原或 dd 取消'
    return { accepted: !row.accepted }
  }
  const r = requestOf(row)
  if (!r) return '游標移到朋友或群組的邀請上再 :accept'
  if (!r.incoming) return `這是你發給 ${row.name} 的邀請，等對方接受`
  if (row.deleted) return '這一列已標記拒絕，按 u 復原或 dd 取消'
  return { accepted: !row.accepted }
}

/** A request line's 往來 cell, in words. */
export function requestText(row: PartyRow): string {
  const g = groupInviteOf(row)
  if (g) {
    if (row.deleted) return '將拒絕'
    if (row.accepted) return '將加入'
    return '邀請你加入'
  }
  const r = requestOf(row)
  if (!r) return ''
  if (row.deleted) return r.incoming ? '將拒絕' : '將收回'
  if (row.accepted) return '將接受'
  return r.incoming ? '想加你為朋友' : '等對方接受'
}

/** What a request line's tooltip says. */
export function requestHint(row: PartyRow, minorUnits = 0): string {
  const g = groupInviteOf(row)
  if (g)
    return `${requestDetail(row, minorUnits, 'gx 先看')}；在帳本欄選記在哪個帳本，:accept 接受，dd 拒絕（:w 儲存）`
  const r = requestOf(row)
  if (!r) return ''
  return r.incoming
    ? `${requestDetail(row, minorUnits)}；:accept 接受，dd 拒絕（:w 儲存）`
    : `${requestDetail(row, minorUnits)}；dd 收回`
}

/**
 * What a friend request or group invite asks and brings, without the grid's
 * keys: what the phone shows with its buttons. `look` is how its page is
 * opened, when that needs saying.
 */
export function requestDetail(
  row: PartyRow,
  minorUnits = 0,
  look = '',
): string {
  const g = groupInviteOf(row)
  if (g)
    return `${g.invitedBy} 邀請你加入「${g.name}」${replacedText(g.replaces, minorUnits)}${namedText(g, minorUnits, look)}`
  const r = requestOf(row)
  if (!r) return ''
  return r.incoming
    ? `@${r.username} 想加你為朋友${replacedText(r.replaces, minorUnits)}`
    : `你邀請了 @${r.username}，等對方接受`
}

/** The expenses already naming someone invited to a group (ADR-220), in words. */
function namedText(g: GroupInvite, minorUnits: number, look: string): string {
  if (g.expenseCount === 0) return ''
  const money = formatAmount(Math.abs(g.net), minorUnits)
  const net =
    g.net > 0 ? `群組欠你 ${money}` : g.net < 0 ? `你欠群組 ${money}` : '已結清'
  return `，已經有 ${g.expenseCount} 筆分帳記了你（${net}${look && `，${look}`}）：接受後逐筆記進帳本等你確認，拒絕則分帳裡的你改成沒有帳號的成員`
}

/** What a request or invite from a placeholder set to the caller brings (ADR-153), in words. */
function replacedText(
  r: PlaceholderReplaced | null | undefined,
  minorUnits: number,
): string {
  if (!r) return ''
  const money = formatAmount(Math.abs(r.net), minorUnits)
  const net =
    r.net > 0 ? `，對方欠你 ${money}` : r.net < 0 ? `，你欠對方 ${money}` : ''
  return `，並把帳上的「${r.name}」設定為你：接受後 ${r.expenses} 筆分帳移到你這裡${net}`
}

// ---------- claim links (ADR-132)

/** The open claim link saved for a friend or person, or null. */
export function openInvite(row: PartyRow): ClaimInvite | null {
  return (savedFriend(row) ?? personOf(row))?.invite ?? null
}

/** Why a line has no claim link, or null when it can have one. */
export function inviteBlocked(row: PartyRow): string | null {
  if (row.deleted) return '這一列已標記刪除'
  if (row.kind === 'group')
    return '群組沒有邀請連結；展開群組（za），邀請裡面的成員'
  if (row.kind === 'request') return '這是朋友邀請，對方已經有帳號'
  if (askedUsername(row) !== null) return '有帳號的朋友不需要邀請連結'
  if (registered(row)) return `${row.name} 已經有自己的帳號了`
  if (!mine(row)) return `${row.name} 是別人新增的，由他邀請`
  if (row.becomes) return '已設定為別人，不需要邀請連結；清空設定為才能邀請'
  return null
}

/**
 * What `:invite` does on a line: `copy` when an open link stays (copy it),
 * else the line with a new link to make on :w (its id from newId), or why
 * not.
 */
export function inviteLine(
  row: PartyRow,
  newId: () => string,
): 'copy' | Partial<PartyRow> | string {
  const blocked = inviteBlocked(row)
  if (blocked) return blocked
  if (row.invite?.action === 'new') return '連結在儲存（:w）後產生'
  if (openInvite(row) && !row.invite) return 'copy'
  return { invite: { id: newId(), action: 'new' } }
}

/** What `:uninvite` does on a line: the link revoked (or the new one dropped), or why not. */
export function uninviteLine(row: PartyRow): Partial<PartyRow> | string {
  if (row.invite?.action === 'new') return { invite: null }
  const open = openInvite(row)
  if (!open || row.invite) return '沒有邀請連結可以作廢'
  return { invite: { id: open.id, action: 'revoke' } }
}

/** The page a claim link opens: registering as this friend. */
export function inviteUrl(origin: string, token: string): string {
  return `${origin}/join/${token}`
}

/** The 邀請 cell in a word or two; inviteHint says the rest. */
export function inviteText(row: PartyRow): string {
  if (!isPerson(row) || askedUsername(row) !== null) return '—'
  if (registered(row)) return '—'
  if (!mine(row)) return '—'
  if (row.invite?.action === 'new') return '待儲存'
  if (row.invite?.action === 'revoke') return '將作廢'
  return openInvite(row) ? '有效' : ''
}

/** What the 邀請 cell's tooltip says. */
export function inviteHint(row: PartyRow): string {
  if (!isPerson(row) || askedUsername(row) !== null) return ''
  if (registered(row)) return `${row.name} 已經有自己的帳號`
  if (!mine(row)) return `${row.name} 是別人新增的，由他邀請`
  if (row.invite?.action === 'new') return '連結在 :w 儲存後產生並複製'
  if (row.invite?.action === 'revoke') return '連結在 :w 儲存後作廢'
  const open = openInvite(row)
  if (!open) return '用 :invite 產生一條連結，對方用它註冊就是這位朋友'
  const d = new Date(open.expiresAt)
  return `連結 ${d.getMonth() + 1}/${d.getDate()} 前有效；:invite 或「複製」再給一次，:uninvite 作廢`
}

/**
 * Whom a group can have as members: friends (those with an account are
 * invited, M15) and the people of the caller's groups without an account
 * (ADR-193: the same person in every group); not deleted, not a request.
 */
export function memberChoices(rows: Array<PartyRow>): Array<PartyRow> {
  return rows.filter(
    (r) =>
      !r.deleted &&
      askedUsername(r) === null &&
      (r.kind === 'friend' || (r.kind === 'person' && !registered(r))),
  )
}

export function validateParty(
  row: PartyRow,
  rows: Array<PartyRow>,
): PartyProblem | null {
  if (row.deleted || row.kind === 'request') return null
  const name = row.name.trim()
  if (!name) return { field: 'name', message: '請輸入名稱' }
  const asked = askedUsername(row)
  if (asked !== null) {
    if (!asked) return { field: 'name', message: '@ 後面接對方的帳號' }
    if (/\s/.test(asked)) return { field: 'name', message: '帳號不能有空白' }
    if (row.invite)
      return { field: 'invite', message: '有帳號的朋友不需要邀請連結' }
    const dup = rows.find(
      (r) => r.id !== row.id && !r.deleted && askedUsername(r) === asked,
    )
    if (dup) return { field: 'name', message: `已經在邀請 @${asked}` }
    return null
  }
  if ([...name].length > 64)
    return { field: 'name', message: '名稱最多 64 個字' }
  // Every friend and group has an account in the budget, and account
  // names are unique there; the caller's people are told apart by name too
  // (ADR-193). Someone else's people are theirs to name.
  const named = (r: PartyRow) =>
    !r.deleted && (r.kind === 'group' || r.kind === 'friend' || mine(r))
  if (
    named(row) &&
    rows.some((r) => r.id !== row.id && named(r) && r.name.trim() === name)
  )
    return { field: 'name', message: `已經有叫「${name}」的朋友、成員或群組` }
  if (row.invite?.action === 'new') {
    const blocked = inviteBlocked(row)
    if (blocked) return { field: 'invite', message: blocked }
  }
  if (becomesChanged(row) && row.becomes && 'placeholderId' in row.becomes) {
    const id = row.becomes.placeholderId
    const other = rows.find((r) => r.id === id)
    if (!other || other.deleted)
      return { field: 'becomes', message: '設定的朋友已經不在名單上' }
    if (other.becomes)
      return {
        field: 'becomes',
        message: `${other.name} 也設定為別人了，不能再把人設定為他`,
      }
  }
  if (row.kind === 'group') {
    if (row.members.length === 0)
      return { field: 'members', message: '群組至少要有一位成員' }
    const people = new Map(rows.map((r) => [r.id, r]))
    for (const id of row.members) {
      const f = people.get(id)
      // A friend deleted here stays a member (ADR-193).
      if (!f || (f.deleted && !f.base))
        return { field: 'members', message: '有成員已經不在名單上' }
    }
    // A member who paid or shared stays (the server also refuses one any
    // expense names, member_in_use).
    for (const m of groupOf(row)?.members ?? []) {
      if (m.role === 'admin' || row.members.includes(m.userId)) continue
      if (m.paid !== 0 || m.share !== 0)
        return {
          field: 'members',
          message: `${m.displayName} 還有群組裡的分帳，不能移除`,
        }
    }
    if (row.archived && !groupOf(row)?.archived) {
      const unsettled = groupOf(row)?.members.some((m) => m.balance !== 0)
      if (unsettled)
        return { field: 'archived', message: '群組還沒結清，結清後才能封存' }
    }
  }
  return null
}

/** Why a line cannot be deleted, or null. */
export function deleteBlocked(
  row: PartyRow,
  rows: Array<PartyRow>,
): string | null {
  if (!row.base || row.kind === 'request') return null
  if (row.kind === 'person')
    return `${row.name} 是群組的成員：在群組的成員欄移除`
  if (expenseCount(row) > 0)
    return row.kind === 'friend'
      ? `還有和 ${row.name} 的分帳，刪掉那些分帳後才能刪除`
      : '群組還有分帳，不能刪除；可以改成封存（x）'
  // A friend still in a group stays a member there (ADR-193).
  void rows
  return null
}

/** Why a member line's 類型 cannot change between 成員 and 朋友, or null (ADR-193). */
export function memberKindBlocked(row: PartyRow): string | null {
  if (row.deleted) return '這一列已標記刪除'
  if (registered(row) && row.kind === 'person')
    return `${row.name} 有自己的帳號：新增一行輸入 @帳號 送朋友邀請`
  if (row.kind === 'friend' && expenseCount(row) > 0)
    return `還有和 ${row.name} 直接的分帳，刪掉那些分帳後才能改回只是成員`
  return null
}

/** Whether a line is someone's saved friend, with a page of their own (gx). */
export function hasFriendPage(row: PartyRow): boolean {
  return row.kind === 'friend' && savedFriend(row) !== null && !row.deleted
}

/** Why a member line's cell cannot be edited, or null (ADR-193). */
export function memberLineLocked(
  row: PartyRow,
  column: PartyColumn,
): string | null {
  if (row.deleted) return '這一列已標記刪除'
  switch (column) {
    case 'name':
      if (registered(row)) return `${row.name} 有自己的帳號，名字由他自己改`
      return mine(row) ? null : `${row.name} 是別人新增的，由他改名字`
    case 'kind':
      return memberKindBlocked(row)
    case 'invite':
      return (
        inviteBlocked(row) ??
        '用 :invite 產生邀請連結（有連結時複製），:uninvite 作廢'
      )
    case 'becomes':
      return becomesBlocked(row)
    case 'balance':
      return '往來是他在這個群組的分帳算出來的'
    default:
      return '成員列只有名稱、類型、邀請和設定為；其他在群組或朋友那一列'
  }
}

/** Why a cell cannot be edited, or null. */
export function lockedReason(
  row: PartyRow,
  column: PartyColumn,
): string | null {
  if (row.deleted) return '這一列已標記刪除，按 u 復原或 dd 取消'
  // A person is edited on their member lines (ADR-193).
  if (row.kind === 'person') return memberLineLocked(row, column)
  if (groupInviteOf(row) && column === 'budget') return null
  if (groupInviteOf(row))
    return '群組邀請：:accept 接受（帳本欄選記在哪個帳本），dd 拒絕'
  if (row.kind === 'request')
    return requestOf(row)?.incoming
      ? '朋友邀請：:accept 接受，dd 拒絕'
      : '你發出的朋友邀請：dd 收回'
  switch (column) {
    case 'name':
      return registered(row) ? '朋友已經有自己的帳號，名字由他自己改' : null
    case 'kind':
      return row.base ? '建立後不能改成朋友或群組' : null
    case 'members':
    case 'archived':
      return row.kind === 'friend' ? '朋友沒有成員和封存，這是群組的設定' : null
    case 'count':
      return '筆數是分帳的數目，到朋友或群組的頁面（gx）新增'
    case 'balance':
      return '往來是分帳算出來的'
    case 'invite':
      return (
        inviteBlocked(row) ??
        '用 :invite 產生邀請連結（有連結時複製），:uninvite 作廢'
      )
    case 'share':
      return '用 :share 產生唯讀的分享連結（有連結時複製），:unshare 停止分享'
    case 'becomes':
      return becomesBlocked(row)
    case 'budget':
      return askedUsername(row) !== null ? '對方接受邀請後才能選帳本' : null
    case 'edit':
      return null
  }
}

/** A balance in words: 小明欠我 300、群組欠我 300、我欠… 、已結清. */
export function partyBalanceText(row: PartyRow, minorUnits: number): string {
  if (row.kind === 'request') return requestText(row)
  return formatAmount(balanceOf(row), minorUnits)
}

/** The 往來 cell's tooltip: who owes whom, in words. */
export function partyBalanceHint(row: PartyRow, minorUnits: number): string {
  if (row.kind === 'request') return requestHint(row, minorUnits)
  const balance = balanceOf(row)
  const money = formatAmount(Math.abs(balance), minorUnits)
  const who = row.kind === 'group' ? '群組' : row.name
  if (balance > 0) return `${who} 欠我 ${money}`
  if (balance < 0) return `我欠 ${who} ${money}`
  return '已結清'
}

/** The members as the cell says them. */
export function membersText(row: PartyRow, rows: Array<PartyRow>): string {
  if (row.kind !== 'group') return ''
  const names = new Map(rows.map((r) => [r.id, r.name]))
  const saved = new Map(
    groupOf(row)?.members.map((m) => [m.userId, m.displayName]) ?? [],
  )
  const pending = new Set(
    groupOf(row)
      ?.members.filter((m) => m.pending)
      .map((m) => m.userId) ?? [],
  )
  return row.members
    .map(
      (id) =>
        (names.get(id) || saved.get(id) || '?') +
        (pending.has(id) ? '（邀請中）' : ''),
    )
    .join('、')
}

export function partyCellText(
  row: PartyRow,
  column: PartyColumn,
  rows: Array<PartyRow>,
): string {
  switch (column) {
    case 'name':
      return row.name
    case 'kind':
      return kindLabels[row.kind]
    case 'members':
      return membersText(row, rows)
    case 'becomes':
      return becomesText(row, rows).replace(/^—$/, '')
    default:
      return ''
  }
}

/** What a typed cell changes, or why it cannot. */
export function partyPatch(
  column: PartyColumn,
  text: string,
): Partial<PartyRow> | string {
  const value = text.trim()
  switch (column) {
    case 'name':
      if (!value) return '請輸入名稱'
      if ([...value].length > 64) return '名稱最多 64 個字'
      return { name: value }
    case 'kind': {
      const kind = newKinds.find((k) => kindLabels[k] === value)
      if (!kind) return '請從清單選：朋友或群組'
      return { kind }
    }
    default:
      return '這一欄不能直接輸入'
  }
}

/** A member line's 類型 picked (ADR-193): 成員 or 朋友, or why not. */
export function memberKindPatch(
  row: PartyRow,
  text: string,
): Partial<PartyRow> | string {
  const kind = memberKinds.find((k) => kindLabels[k] === text.trim())
  if (!kind) return '請從清單選：成員或朋友'
  if (kind === row.kind) return {}
  const blocked = memberKindBlocked(row)
  if (blocked) return blocked
  return { kind }
}

// ---------- the members picker (ADR-120)

/** Someone added from the picker by name, saved with the group as a new person (ADR-193). */
export interface AddedFriend {
  id: string
  name: string
}

/** What the picker holds while it is open: the members, in order, and friends it added. */
export interface MemberPick {
  members: Array<string>
  added: Array<AddedFriend>
}

/** The value of the option that adds a new friend by the name typed. */
export const NEW_FRIEND = 'new:'

export interface MemberOption {
  /** A friend's id, or NEW_FRIEND and the name. */
  value: string
  label: string
  hint?: string
}

/** How a member is called: their line's name, or the saved member's. */
export function memberName(
  rows: Array<PartyRow>,
  group: PartyRow,
  id: string,
  added: Array<AddedFriend> = [],
): string {
  return (
    added.find((a) => a.id === id)?.name ||
    rows.find((r) => r.id === id)?.name ||
    groupOf(group)?.members.find((m) => m.userId === id)?.displayName ||
    '?'
  )
}

/**
 * Whether a registered member has not accepted the group's invite yet (M15);
 * the page shows them greyed rather than naming it in the members cell.
 */
export function memberPending(group: PartyRow, id: string): boolean {
  return !!groupOf(group)?.members.find((m) => m.userId === id)?.pending
}

/**
 * The friends the picker offers for what is typed: friends not in the group
 * yet whose name has it (those starting with it first, then by name), and
 * a new friend of that name when no friend has exactly it.
 */
export function memberOptions(
  rows: Array<PartyRow>,
  _group: PartyRow,
  pick: MemberPick,
  query: string,
): Array<MemberOption> {
  const q = query.trim().toLowerCase()
  const candidates = memberChoices(rows)
    .filter((f) => !pick.members.includes(f.id))
    .filter((f) => !q || f.name.toLowerCase().includes(q))
    .toSorted(
      (x, y) =>
        Number(!x.name.toLowerCase().startsWith(q)) -
          Number(!y.name.toLowerCase().startsWith(q)) ||
        x.name.localeCompare(y.name, 'zh-Hant'),
    )
  const options: Array<MemberOption> = candidates.map((f) => ({
    value: f.id,
    label: f.name || '（未命名）',
    hint: !f.base
      ? '未儲存'
      : registered(f)
        ? '有帳號：會收到邀請'
        : f.kind === 'person'
          ? `在${groupsOf(rows, f.id)
              .map((g) => `「${g.name}」`)
              .join('、')}`
          : undefined,
  }))
  const typed = query.trim()
  const taken = [
    ...rows.filter((r) => !r.deleted).map((r) => r.name.trim()),
    ...pick.added.map((x) => x.name),
  ]
  // Registered friends are asked (`@username`), not added to groups here.
  // Someone of that name already listed is offered instead of a second
  // one (ADR-193).
  if (typed && !typed.startsWith('@') && !taken.includes(typed))
    options.push({
      value: NEW_FRIEND + typed,
      label: `新增成員「${typed}」`,
      hint: '只在群組裡',
    })
  return options
}

/** The pick with an option taken: a friend joins, or a new one is added and joins. */
export function takeMember(
  pick: MemberPick,
  option: MemberOption,
  newId: () => string,
): MemberPick {
  if (option.value.startsWith(NEW_FRIEND)) {
    const added = { id: newId(), name: option.value.slice(NEW_FRIEND.length) }
    return {
      members: [...pick.members, added.id],
      added: [...pick.added, added],
    }
  }
  if (pick.members.includes(option.value)) return pick
  return { ...pick, members: [...pick.members, option.value] }
}

/** Why a member cannot leave the group: they paid or shared in it. */
export function memberLocked(
  group: PartyRow,
  id: string,
  rows: Array<PartyRow>,
): string | null {
  const m = groupOf(group)?.members.find((x) => x.userId === id)
  if (!m || (m.paid === 0 && m.share === 0)) return null
  return `${memberName(rows, group, id)} 有群組裡的分帳，不能移除`
}

/** The pick without a member, or why they stay. */
export function dropMember(
  pick: MemberPick,
  group: PartyRow,
  id: string,
  rows: Array<PartyRow>,
): MemberPick | string {
  const locked = memberLocked(group, id, rows)
  if (locked) return locked
  return {
    members: pick.members.filter((m) => m !== id),
    added: pick.added.filter((a) => a.id !== id),
  }
}

/**
 * The lines with the pick applied: the group's members set, and the people
 * it added (and kept) as new people, members and not friends (ADR-193);
 * or why not.
 */
export function applyMemberPick(
  rows: Array<PartyRow>,
  groupId: string,
  pick: MemberPick,
): Array<PartyRow> | string {
  if (pick.members.length === 0) return '群組至少要有一位成員'
  let next = rows.map((r) =>
    r.id === groupId ? { ...r, members: pick.members } : r,
  )
  for (const a of pick.added) {
    if (!pick.members.includes(a.id)) continue
    next = [...next, { ...newPartyRow(a.id, 'person'), name: a.name }]
  }
  return next
}

// ---------- problems from the server

export function partyProblemColumn(field: string): PartyColumn | null {
  return (partyColumns as Array<string>).includes(field)
    ? (field as PartyColumn)
    : null
}

export const partyProblemMessages: Record<string, string> = {
  invalid_name: '名稱是 1 到 64 個字',
  not_placeholder: '朋友已經有自己的帳號，名字由他自己改',
  not_found: '找不到，可能已在別處刪除',
  forbidden: '只有群組的管理者能修改',
  duplicate_member: '成員重複了',
  not_friend: '成員要是你的朋友，或你群組裡的人',
  not_creator: '這位是別人新增的，由他改名字、邀請或設定',
  placeholder_shared: '還有別人和他直接分帳；請改用邀請連結讓他註冊',
  registered_member: '有帳號的朋友之後才能加入群組',
  member_in_use: '有成員還有群組裡的分帳，不能移除',
  group_not_settled: '群組還沒結清，結清後才能封存',
  group_in_use: '群組還有分帳，不能刪除；可以改成封存',
  friend_in_use: '還有和這位朋友的分帳，刪掉那些分帳後才能刪除',
  user_not_found: '沒有這個帳號；請對方給你他登入用的帳號',
  own_username: '這是你自己的帳號',
  duplicate_request: '同一個人邀請了兩次',
  already_friends: '你們已經是朋友了',
  already_requested: '已經邀請過，等對方接受',
  budget_currency: '帳本的幣別和分帳的不一樣',
  budget_not_writable: '請選一個你能記帳的帳本',
  invalid_policy: '請從清單選誰可以修改',
  placeholder_edits: '還沒有帳號的朋友不會修改分帳',
  duplicate_id: '這一列重複出現',
  duplicate: '這條連結已經存在，請重新整理',
  invalid_target: '輸入 @帳號，或從清單選你的另一位沒有帳號的朋友',
  merge_pending: '這位朋友已設定為別人，不需要邀請連結',
  named_twice: '有分帳同時列了這兩位，先修改或刪除那些分帳再設定',
}

/** A problem from the server in words; named_twice also says which expenses (`11/5 民宿`). */
export function partyProblemMessage(
  code: string,
  message: string,
): string | null {
  const known = partyProblemMessages[code] as string | undefined
  if (!known) return null
  if (code === 'named_twice') {
    const which = message.split(': ').at(1)
    if (which)
      return `有分帳同時列了這兩位（${which}），先修改或刪除那些分帳再設定`
  }
  return known
}

// ---------- standard mode (ADR-155): saving line by line, copy and paste

/**
 * The lines held back from a save with those of `held`: a group naming a
 * held new friend as a member (the friend would not exist yet), and a
 * deleted friend a held group still has (the group would still have them).
 */
export function heldWith(
  rows: Array<PartyRow>,
  held: ReadonlySet<string>,
): Set<string> {
  const out = new Set(held)
  for (;;) {
    const before = out.size
    for (const r of rows) {
      if (out.has(r.id) || r.deleted || r.kind !== 'group') continue
      const newFriend = r.members.some((id) => {
        const f = rows.find((x) => x.id === id)
        return out.has(id) && f !== undefined && !f.base
      })
      if (newFriend) out.add(r.id)
    }
    for (const r of rows) {
      if (out.has(r.id) || !r.deleted || r.kind !== 'friend') continue
      const inHeld = rows.some(
        (g) =>
          g.kind === 'group' &&
          out.has(g.id) &&
          (g.members.includes(r.id) ||
            (groupOf(g)?.members.some((m) => m.userId === r.id) ?? false)),
      )
      if (inHeld) out.add(r.id)
    }
    if (out.size === before) return out
  }
}

const kindRank: Record<PartyKind, number> = {
  group: 0,
  friend: 1,
  request: 2,
  person: 3,
}

/**
 * The lines in the order the page had them (`order`, line ids), each kind
 * kept together; lines the page did not have go last in their kind.
 */
export function keepOrder(
  rows: Array<PartyRow>,
  order: Array<string>,
): Array<PartyRow> {
  const place = new Map(order.map((id, i) => [id, i]))
  const last = order.length
  return rows.toSorted(
    (a, b) =>
      kindRank[a.kind] - kindRank[b.kind] ||
      (place.get(a.id) ?? last) - (place.get(b.id) ?? last),
  )
}

/**
 * A line changed while its save was out: the saved line (`saved`, as the
 * server has it now) with what was changed since `sent`; null when the line
 * is gone from the server.
 */
export function changedSince(
  sent: PartyRow,
  now: PartyRow,
  saved: PartyRow | undefined,
): PartyRow | null {
  if (!saved) return null
  const out: PartyRow = { ...saved }
  for (const k of Object.keys(now) as Array<keyof PartyRow>) {
    if (k === 'id' || k === 'base') continue
    if (JSON.stringify(sent[k]) !== JSON.stringify(now[k]))
      Object.assign(out, { [k]: now[k] })
  }
  return out
}

/** A name not taken yet for a copy: `花蓮（複製）`, `花蓮（複製 2）`… */
export function copyName(name: string, rows: Array<PartyRow>): string {
  const taken = new Set(rows.filter((r) => !r.deleted).map((r) => r.name))
  for (let n = 1; ; n++) {
    const tail = n === 1 ? '（複製）' : `（複製 ${n}）`
    const head = [...name.trim()].slice(0, 64 - [...tail].length).join('')
    if (!taken.has(head + tail)) return head + tail
  }
}

/** A new group with a group's members, its rule and its budget (pasting it, duplicating it). */
export function copyGroup(
  row: PartyRow,
  rows: Array<PartyRow>,
  id: string,
): PartyRow {
  const friends = new Set(memberChoices(rows).map((r) => r.id))
  return {
    ...newPartyRow(id, 'group'),
    name: copyName(row.name, rows),
    members: row.members.filter((m) => friends.has(m)),
    budgetId: row.budgetId,
    editPolicy: row.editPolicy,
  }
}

/** The columns copied, as the grid shows them. */
const copyColumns: Array<PartyColumn> = [
  'name',
  'kind',
  'members',
  'budget',
  'count',
  'balance',
]

/** The columns a pasted line is read from (the others are shown, not typed). */
const pasteColumns: Array<PartyColumn> = ['name', 'kind', 'members', 'budget']

/**
 * Lines as spreadsheet cells (ADR-155): a header row of the grid's labels,
 * then each line as the grid shows it (members by name, the budget's name,
 * the number of expenses and the balance), so they paste into Excel.
 */
export function partyCells(
  picked: Array<PartyRow>,
  rows: Array<PartyRow>,
  budgets: Array<BudgetChoice>,
  minorUnits: number,
): Array<Array<string>> {
  return [
    copyColumns.map((c) => partyLabels[c]),
    ...picked.map((r) => [
      r.name,
      kindLabels[r.kind],
      membersText(r, rows),
      budgetText(r, budgets).replace(/^—$/, ''),
      r.base && r.kind !== 'request' ? String(expenseCount(r)) : '',
      r.base ? partyBalanceText(r, minorUnits) : '',
    ]),
  ]
}

/**
 * Spreadsheet lines as new friends and groups (ADR-155): columns by a header
 * row of the grid's labels, else 名稱, 類型, 成員, 帳本 in order. A line is a
 * friend unless its 類型 says 群組 (or it lists members); members are found
 * among the friends by name, those pasted before included; the budget by
 * name. A line that cannot be read is left out and named in `problems`
 * (1-based, counting the lines pasted).
 */
export function partiesFromCells(
  lines: Array<Array<string>>,
  rows: Array<PartyRow>,
  budgets: Array<BudgetChoice>,
  fresh: (kind: PartyKind) => PartyRow,
): {
  rows: Array<PartyRow>
  problems: Array<{ line: number; message: string }>
} {
  const labels = new Map(partyColumns.map((c) => [partyLabels[c], c] as const))
  const head = lines[0] ?? []
  const named = head.length > 0 && head.every((t) => labels.has(t.trim()))
  const columns: Array<PartyColumn | undefined> = named
    ? head.map((t) => labels.get(t.trim()))
    : pasteColumns
  const made: Array<PartyRow> = []
  const problems: Array<{ line: number; message: string }> = []
  ;(named ? lines.slice(1) : lines).forEach((cells, i) => {
    const values = new Map<PartyColumn, string>()
    cells.forEach((text, k) => {
      const c = columns[k]
      if (c && pasteColumns.includes(c) && text.trim() !== '')
        values.set(c, text.trim())
    })
    const fail = (c: PartyColumn, message: string) => {
      problems.push({ line: i + 1, message: `${partyLabels[c]}：${message}` })
    }
    let kind: PartyKind = values.has('members') ? 'group' : 'friend'
    const kindText = values.get('kind')
    if (kindText !== undefined) {
      const p = partyPatch('kind', kindText)
      if (typeof p === 'string') return fail('kind', p)
      kind = p.kind ?? kind
    }
    const name = partyPatch('name', values.get('name') ?? '')
    if (typeof name === 'string') return fail('name', name)
    const all = [...rows, ...made]
    if (all.some((r) => !r.deleted && r.name.trim() === name.name))
      return fail('name', `已經有叫「${name.name}」的朋友或群組`)
    let row: PartyRow = { ...fresh(kind), ...name }
    const members = values.get('members')
    if (kind === 'group' && members !== undefined) {
      const friends = memberChoices(all)
      const ids: Array<string> = []
      for (const part of members.split(/[、,，]/)) {
        const who = part.replace(/（邀請中）$/, '').trim()
        if (!who) continue
        const f = friends.find((r) => r.name.trim() === who)
        if (!f) return fail('members', `沒有叫「${who}」的朋友`)
        if (!ids.includes(f.id)) ids.push(f.id)
      }
      row = { ...row, members: ids }
    }
    const budget = values.get('budget')
    if (budget !== undefined && askedUsername(row) === null) {
      const p = budgetPatch(row, budget, budgets)
      if (typeof p === 'string') return fail('budget', p)
      const chosen = budgets.find((b) => b.id === p.budgetId)
      row = {
        ...row,
        budgetId: chosen?.isDefault ? null : (p.budgetId ?? null),
      }
    }
    made.push(row)
  })
  return { rows: made, problems }
}
