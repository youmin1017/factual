import type { Schemas } from './api'

// The caller's access tokens (ADR-184..190), on a page for each thing they
// open (ADR-241): the MCP page has the connector's, with the OAuth
// authorizations made by connecting from Claude, and the 手機通知 page the
// phones', which can only send notifications. Both are the same lines,
// saved the same way; a page shows its own purpose's and makes only those.
// On the MCP page a token's name is typed, `x` (or the 可以記帳 tick) lets it
// write or only read (ADR-185), `o` makes a new token and `dd` revokes one
// at :w (a new one simply goes); an authorization is made only by
// connecting from Claude and is renamed, switched and revoked the same way.
// A new token itself is shown once, after the save that made it, and never
// goes into a draft: the page keeps no draft at all. Pure, tested with node.

export type AccessToken = Schemas['AccessToken']
export type AccessTokenBatch = Schemas['AccessTokenBatch']
export type TokenPurpose = Schemas['AccessTokenPurpose']

export type TokenColumn = 'name' | 'kind' | 'write' | 'created' | 'used'

/** A page's columns: a phone's tokens are all alike, with nothing to switch. */
export const tokenColumns: Record<TokenPurpose, Array<TokenColumn>> = {
  connector: ['name', 'kind', 'write', 'created', 'used'],
  phone: ['name', 'created', 'used'],
}

export const tokenLabels: Record<TokenColumn, string> = {
  name: '名稱',
  kind: '類型',
  write: '可以記帳',
  created: '建立',
  used: '上次使用',
}

/** A token or an authorization as a line of the grid. */
export interface TokenLine {
  /** The token's id (chosen here for a new one). */
  id: string
  name: string
  /** What it opens: the connector, or sending a phone's notifications. */
  purpose: TokenPurpose
  /** May record transactions, allocate and add shared expenses. */
  write: boolean
  /** The saved token; null for one not saved yet. */
  base: AccessToken | null
  /** A saved token marked to be revoked. */
  deleted: boolean
}

export type TokenStatus = 'clean' | 'new' | 'changed' | 'deleted'

/** The saved tokens made for `purpose`, as its page's lines. */
export function tokenLines(
  saved: Array<AccessToken>,
  purpose: TokenPurpose,
): Array<TokenLine> {
  return saved
    .filter((t) => t.purpose === purpose)
    .map((t) => ({
      id: t.id,
      name: t.name,
      purpose: t.purpose,
      write: t.write,
      base: t,
      deleted: false,
    }))
}

/**
 * A new token: the connector's is allowed to write, which is what it is
 * usually made for; a phone's never is.
 */
export function newTokenLine(id: string, purpose: TokenPurpose): TokenLine {
  return {
    id,
    name: '',
    purpose,
    write: purpose === 'connector',
    base: null,
    deleted: false,
  }
}

/** Whether the line is an OAuth authorization rather than a personal token. */
export function isOAuthLine(line: TokenLine): boolean {
  return line.base?.client != null
}

export function tokenStatus(line: TokenLine): TokenStatus {
  if (!line.base) return 'new'
  if (line.deleted) return 'deleted'
  return line.name.trim() !== line.base.name || line.write !== line.base.write
    ? 'changed'
    : 'clean'
}

/** Whether :w has something to send for the line. */
export function tokenChanged(line: TokenLine): boolean {
  return tokenStatus(line) !== 'clean'
}

/** A name to take after: what a token of the purpose is given to. */
export const tokenExamples: Record<TokenPurpose, string> = {
  connector: 'Claude Code',
  phone: '我的手機',
}

/** Why the line cannot be saved, or null. */
export function tokenProblem(line: TokenLine): string | null {
  if (line.deleted) return null
  const name = line.name.trim()
  if (!name) return `請替權杖取個名稱，例如 ${tokenExamples[line.purpose]}`
  if ([...name].length > 200) return '名稱太長了（最多 200 個字）'
  return null
}

/** The batch's problem codes, as the page says them. */
export const tokenProblemMessages: Record<string, string> = {
  name_required: '請替權杖取個名稱',
  name_too_long: '名稱太長了（最多 200 個字）',
  not_found: '找不到，可能已在別處撤銷',
  duplicate_id: '這一列重複出現',
  token_purpose_fixed: '權杖的用途建立後不能改，請新增一個',
}

/** What :w sends for the lines changed. */
export function tokenBatch(lines: Array<TokenLine>): AccessTokenBatch {
  return {
    upserts: lines
      .filter((l) => !l.deleted && tokenChanged(l))
      .map((l) => ({
        id: l.id,
        name: l.name.trim(),
        write: l.write,
        ...(l.base ? {} : { purpose: l.purpose }),
      })),
    deletes: lines.filter((l) => l.deleted && l.base).map((l) => l.id),
  }
}

/** The connector's address on this site. */
export function mcpUrl(origin: string): string {
  return `${origin}/api/mcp`
}

/**
 * The Claude Code command that adds this site as a connector: with a
 * token, or without one to sign in with OAuth when it is first used.
 */
export function mcpCommand(origin: string, token?: string): string {
  const add = `claude mcp add --transport http factual ${mcpUrl(origin)}`
  return token ? `${add} --header "Authorization: Bearer ${token}"` : add
}

/** Where a phone sends its notifications on this site (ADR-242). */
export function phoneUrl(origin: string): string {
  return `${origin}/api/phone-notifications`
}

/** The value of the Authorization header a phone's token goes into. */
export function phoneHeader(token: string): string {
  return `Bearer ${token}`
}

/**
 * The body MacroDroid sends: the app, the title and the text, a line each.
 * As text/plain: MacroDroid does not escape what it puts in, so a quote or
 * a line break in a notification would break JSON.
 */
export const phoneBody = '{not_app_name}\n{not_title}\n{notification}'

/** What a line of the MCP page is: a token, or a connection from a site. */
export function tokenKindText(line: TokenLine): string {
  return line.base?.client ? `連線・${line.base.client}` : '權杖'
}

/** What a token may do, in words. */
export function tokenAccessText(write: boolean): string {
  return write ? '可以記帳' : '只能讀取'
}

/** A date as the page writes it: 2026/12/4. */
export function dateText(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

/** A line's cell as text (also what is copied). */
export function tokenCellText(line: TokenLine, col: TokenColumn): string {
  switch (col) {
    case 'name':
      return line.name
    case 'kind':
      return tokenKindText(line)
    case 'write':
      return line.write ? '是' : '否'
    case 'created':
      return line.base ? dateText(line.base.createdAt) : ''
    case 'used':
      if (!line.base) return ''
      return line.base.lastUsedAt ? dateText(line.base.lastUsedAt) : '還沒用過'
  }
}

/**
 * A page's lines after a save: what the server answered, with the lines still
 * unsaved (typed in, refused, changed meanwhile) laid over it, new ones
 * first, in the order they stood.
 */
export function mergeSaved(
  saved: Array<AccessToken>,
  purpose: TokenPurpose,
  unsaved: Array<TokenLine>,
): Array<TokenLine> {
  const left = new Map(unsaved.map((l) => [l.id, l]))
  const fresh = tokenLines(saved, purpose).map((l) => {
    const mine = left.get(l.id)
    return mine ? { ...mine, base: l.base } : l
  })
  const known = new Set(fresh.map((l) => l.id))
  return [...unsaved.filter((l) => !l.base && !known.has(l.id)), ...fresh]
}
