import { amountInputValue, formatAmount, parseAmount } from './money.ts'
import type { Account, CardSettings } from './accounts.ts'
import type { Option } from './form.ts'

// A credit card's statement settings as lines of the accounts grid, under
// the card's line, as a loan's terms are (ADR-110, ADR-117): two settings
// to a line, edited with i like any cell; the account it is paid from is
// picked from the completion list, as is how its due date is counted: a
// day of the month or a number of days after the statement day (ADR-148).
// The number's last four digits, which the bank's notifications name the
// card by, are on the last line (ADR-245). Cards of one bank share a limit
// in a named group (額度群組, ADR-248): 信用額度 is then the group's total,
// the same for all its cards, and 卡片額度 an optional cap of the card's own.
// Kept as text while edited, so a card can be half filled in until :w.
// Pure, tested.

export type CardCellKey =
  | 'statementDay'
  | 'dueBasis'
  | 'dueDay'
  | 'limit'
  | 'group'
  | 'cardLimit'
  | 'available'
  | 'autopay'
  | 'lastFour'

export interface CardCell {
  key: CardCellKey
  label: string
}

export interface CardLine {
  cells: Array<CardCell>
}

/** The settings as the lines hold them: text, '' for not set. */
export interface CardValues {
  statementDay: string
  /** Whether dueDay counts days after the statement day (結帳日 + N 天). */
  dueAfter: boolean
  dueDay: string
  /** The credit limit: the card's own, or its group's total while in one. */
  limit: string
  /** The group of cards sharing the limit it is in; '' for none. */
  groupId: string
  groupName: string
  /** In a group, the card's own cap; '' for none. */
  cardLimit: string
  /** The account it is paid from; '' for none. */
  autopay: string
  /** The card number's last four digits; '' for not given. */
  lastFour: string
}

/** Cards sharing a credit limit: the group's name and total, as text. */
export interface LimitGroup {
  name: string
  limit: string
}

export interface CardRefs {
  /** Accounts a card can be paid from, by id. */
  payers: Map<string, string>
  /** The budget's groups of cards sharing a limit, by id. */
  groups: Map<string, LimitGroup>
  /**
   * What the card can still be charged, as the server worked it out; null
   * without a limit, 'unsaved' while the limits typed are not saved.
   */
  available: number | null | 'unsaved'
  minorUnits: number
}

/** The due day's range: a day of the month, or days after the statement day. */
const MAX_DAY = 31
const MAX_AFTER = 60

export const LAST_FOUR_WRONG = '卡號末四碼是四個數字，例如 2700'

/** Whether a text is a card number's last four digits. */
export function isLastFour(text: string): boolean {
  return /^\d{4}$/.test(text)
}

const basisLabels = { day: '每月固定日', after: '結帳日後天數' }

export function cardLines(v: CardValues): Array<CardLine> {
  return [
    {
      cells: [
        { key: 'statementDay', label: '結帳日（日）' },
        { key: 'dueBasis', label: '截止日算法' },
      ],
    },
    {
      cells: [
        {
          key: 'dueDay',
          label: v.dueAfter ? '繳款截止日（結帳後天數）' : '繳款截止日（日）',
        },
      ],
    },
    {
      cells: [
        { key: 'limit', label: v.groupId ? '信用額度（共用）' : '信用額度' },
        { key: 'group', label: '額度群組' },
      ],
    },
    {
      cells: [
        ...(v.groupId
          ? [{ key: 'cardLimit' as const, label: '卡片額度' }]
          : []),
        { key: 'available', label: '可用額度' },
      ],
    },
    {
      cells: [
        { key: 'autopay', label: '自動扣繳' },
        { key: 'lastFour', label: '卡號末四碼' },
      ],
    },
  ]
}

export function cardValuesOf(
  card: CardSettings | null,
  minorUnits: number,
): CardValues {
  const text = (n: number | null | undefined) =>
    n == null ? '' : amountInputValue(n, minorUnits)
  const grouped = Boolean(card?.limitGroupId)
  return {
    statementDay: card ? String(card.statementDay) : '',
    dueAfter: card?.dueAfterStatement ?? false,
    dueDay: card ? String(card.dueDay) : '',
    limit: text(grouped ? card?.groupLimit : card?.creditLimit),
    groupId: card?.limitGroupId ?? '',
    groupName: card?.limitGroupName ?? '',
    cardLimit: grouped ? text(card?.creditLimit) : '',
    autopay: card?.autopayAccountId ?? '',
    lastFour: card?.lastFour ?? '',
  }
}

const NO_AUTOPAY = '不扣繳'
export const NO_GROUP = '不共用'

// ---------- cards sharing a limit (ADR-248)

/** The groups the cards are in, by id, as their values name them. */
export function limitGroups(
  cards: Iterable<CardValues>,
): Map<string, LimitGroup> {
  const groups = new Map<string, LimitGroup>()
  for (const v of cards)
    if (v.groupId && !groups.has(v.groupId))
      groups.set(v.groupId, { name: v.groupName, limit: v.limit })
  return groups
}

// The options that take what was typed as a name: these, the name, 」.
const NEW_GROUP = '新增群組「'
const renameGroup = (from: string) => `把「${from}」改名為「`

export const newGroupLabel = (name: string) => `${NEW_GROUP}${name}」`

/**
 * What a name no group has yet can be: a new group's, and the new name of
 * the group the card is in. None for the name of a group there is.
 */
export function newNameOptions(
  v: CardValues,
  typed: string,
  groups: Map<string, LimitGroup>,
): Array<Option> {
  const name = typed.trim()
  if (!name || name === NO_GROUP) return []
  if ([...groups.values()].some((g) => g.name === name)) return []
  const labels = [newGroupLabel(name)]
  if (v.groupId) labels.push(`${renameGroup(v.groupName)}${name}」`)
  return labels.map((label) => ({ value: label, label }))
}

const MAX_GROUP_NAME = 64

/**
 * The settings in the group picked: one there is by its name, a new one or
 * a new name by its option's label, or none. A card joining keeps its own
 * limit as its cap, and has it again as its limit when it leaves; a new
 * group takes it over as the total.
 */
export function takeGroup(
  v: CardValues,
  text: string,
  groups: Map<string, LimitGroup>,
): CardValues | string {
  const value = text.trim()
  const own = v.groupId ? v.cardLimit : v.limit
  if (value === '' || value === NO_GROUP)
    return v.groupId
      ? { ...v, groupId: '', groupName: '', limit: own, cardLimit: '' }
      : v
  const tooLong = (name: string) =>
    [...name].length > MAX_GROUP_NAME
      ? `群組的名字最多 ${MAX_GROUP_NAME} 個字`
      : null
  for (const [groupId, g] of groups) {
    if (g.name !== value) continue
    return groupId === v.groupId
      ? v
      : { ...v, groupId, groupName: g.name, limit: g.limit, cardLimit: own }
  }
  const named = (before: string) =>
    value.startsWith(before) && value.endsWith('」')
      ? value.slice(before.length, -1)
      : ''
  const renamed = v.groupId ? named(renameGroup(v.groupName)) : ''
  if (renamed) return tooLong(renamed) ?? { ...v, groupName: renamed }
  const made = named(NEW_GROUP)
  if (made)
    return (
      tooLong(made) ?? {
        ...v,
        groupId: crypto.randomUUID(),
        groupName: made,
        limit: own,
        cardLimit: '',
      }
    )
  return `沒有叫「${value}」的額度群組：要新增就從清單選「新增群組」`
}

/**
 * Another card's settings after a card of its group was changed: the name
 * and the total are the group's, so they change for all its cards.
 */
export function followGroup(v: CardValues, changed: CardValues): CardValues {
  return v.groupId &&
    v.groupId === changed.groupId &&
    (v.groupName !== changed.groupName || v.limit !== changed.limit)
    ? { ...v, groupName: changed.groupName, limit: changed.limit }
    : v
}

/** Whether two cards' settings have the same limits, for what is left of them. */
export function sameLimits(a: CardValues, b: CardValues): boolean {
  return (
    a.limit === b.limit &&
    a.groupId === b.groupId &&
    a.cardLimit === b.cardLimit
  )
}

/** What a card can still be charged, as it is shown. */
export interface CreditLeft {
  /** 可用額度, or 超額 when over the limit. */
  label: string
  over: boolean
  /** What is left, or by how much it is over. */
  amount: number
  /** The group sharing the limit, and its total. */
  shared: { name: string; limit: number } | null
}

/** What a card can still be charged (可用額度); null for one without a limit. */
export function creditLeft(
  a: Pick<Account, 'availableCredit' | 'card'>,
): CreditLeft | null {
  const left = a.availableCredit
  if (left == null) return null
  const over = left < 0
  const { limitGroupName: name, groupLimit: limit } = a.card ?? {}
  return {
    label: over ? '超額' : '可用額度',
    over,
    amount: Math.abs(left),
    shared: name && limit != null ? { name, limit } : null,
  }
}

/** What a card's limits come to, or why they do not. */
export function limitsOf(
  v: CardValues,
  minorUnits: number,
):
  | Pick<
      CardSettings,
      'creditLimit' | 'limitGroupId' | 'limitGroupName' | 'groupLimit'
    >
  | string {
  const limit = readLimit(v.limit, '信用額度', minorUnits)
  if (typeof limit === 'string') return limit
  if (!v.groupId)
    return {
      creditLimit: limit,
      limitGroupId: null,
      limitGroupName: null,
      groupLimit: null,
    }
  if (limit === null) return `信用額度要填「${v.groupName}」這組卡共用的總額度`
  const creditLimit = readLimit(v.cardLimit, '卡片額度', minorUnits)
  if (typeof creditLimit === 'string') return creditLimit
  return {
    creditLimit,
    limitGroupId: v.groupId,
    limitGroupName: v.groupName,
    groupLimit: limit,
  }
}

/** A limit as typed: null for none, or why it is not one. */
function readLimit(
  text: string,
  label: string,
  minorUnits: number,
): number | null | string {
  if (text.trim() === '') return null
  const n = parseAmount(text, minorUnits)
  return n === null || n < 0 ? `${label}的金額不對，例如 100000` : n
}

// ---------- cells

/** A value as the cell shows it, and as editing starts from. */
export function cardCellText(
  v: CardValues,
  cell: CardCell,
  refs: CardRefs,
): string {
  switch (cell.key) {
    case 'statementDay':
      return v.statementDay
    case 'dueBasis':
      return v.dueAfter ? basisLabels.after : basisLabels.day
    case 'dueDay':
      return v.dueDay
    case 'limit':
      return v.limit
    case 'group':
      return v.groupName
    case 'cardLimit':
      return v.cardLimit
    case 'available': {
      if (typeof refs.available !== 'number') return ''
      const text = formatAmount(Math.abs(refs.available), refs.minorUnits)
      return refs.available < 0 ? `超額 ${text}` : text
    }
    case 'autopay':
      return v.autopay ? (refs.payers.get(v.autopay) ?? '') : NO_AUTOPAY
    case 'lastFour':
      return v.lastFour
  }
}

/** What an empty cell says, in the muted colour. */
export function cardCellPlaceholder(
  v: CardValues,
  cell: CardCell,
  refs: CardRefs,
): string {
  switch (cell.key) {
    case 'limit':
      return v.groupId ? '整組共用的總額度' : '不填'
    case 'cardLimit':
    case 'lastFour':
      return '不填'
    case 'group':
      return NO_GROUP
    case 'available':
      return refs.available === 'unsaved' ? '儲存後計算' : '—'
    case 'statementDay':
      return `1–${MAX_DAY}`
    case 'dueDay':
      return v.dueAfter ? `1–${MAX_AFTER}，例如 18` : `1–${MAX_DAY}`
    default:
      return ''
  }
}

/**
 * How a cell's value is typed and shown: an amount (digits grouped as the
 * user prefers, ADR-122), a plain number, or text.
 */
export function cardCellNumeric(cell: CardCell): 'amount' | 'number' | null {
  switch (cell.key) {
    case 'limit':
    case 'cardLimit':
      return 'amount'
    case 'autopay':
    case 'dueBasis':
    case 'group':
      return null
    default:
      return 'number'
  }
}

/** Why a cell cannot be edited, or null when it can. */
export function cardCellLocked(cell: CardCell): string | null {
  return cell.key === 'available'
    ? '可用額度是算出來的：信用額度扣掉欠款和還沒入帳的分期'
    : null
}

/** Whether a cell shows something wrong: a card over its limit. */
export function cardCellAlarm(cell: CardCell, refs: CardRefs): boolean {
  return (
    cell.key === 'available' &&
    typeof refs.available === 'number' &&
    refs.available < 0
  )
}

/** The options of a choice, picked from the completion list; null for typed values. */
export function cardCellOptions(
  cell: CardCell,
  refs: CardRefs,
): Array<Option> | null {
  if (cell.key === 'dueBasis')
    return [
      { value: 'day', label: basisLabels.day },
      { value: 'after', label: basisLabels.after },
    ]
  if (cell.key === 'group')
    return [NO_GROUP, ...[...refs.groups.values()].map((g) => g.name)].map(
      (label) => ({ value: label, label }),
    )
  if (cell.key !== 'autopay') return null
  return [
    { value: '', label: NO_AUTOPAY },
    ...[...refs.payers].map(([value, label]) => ({ value, label })),
  ]
}

/** The settings with a value typed or picked, or why it cannot be. */
export function cardCellPatch(
  v: CardValues,
  cell: CardCell,
  text: string,
  refs: CardRefs,
): CardValues | string {
  const value = text.trim()
  switch (cell.key) {
    case 'statementDay':
    case 'dueDay': {
      if (value === '') return { ...v, [cell.key]: '' }
      const n = Number(value)
      if (cell.key === 'dueDay' && v.dueAfter) {
        if (!/^\d+$/.test(value) || n < 1 || n > MAX_AFTER)
          return `請輸入結帳日後 1 到 ${MAX_AFTER} 天，例如 18`
        return { ...v, dueDay: String(n) }
      }
      if (!/^\d+$/.test(value) || n < 1 || n > MAX_DAY)
        return `請輸入 1 到 ${MAX_DAY} 的日子，例如 5`
      return { ...v, [cell.key]: String(n) }
    }
    case 'dueBasis': {
      const after =
        value === basisLabels.after || value === 'after'
          ? true
          : value === basisLabels.day || value === 'day'
            ? false
            : null
      if (after === null)
        return `截止日算法請選「${basisLabels.day}」或「${basisLabels.after}」`
      if (after === v.dueAfter) return v
      // A number that does not fit the other way is cleared, to be typed again.
      const fits = Number(v.dueDay) <= (after ? MAX_AFTER : MAX_DAY)
      return { ...v, dueAfter: after, dueDay: fits ? v.dueDay : '' }
    }
    case 'limit':
    case 'cardLimit': {
      const label = cell.key === 'limit' ? '信用額度' : '卡片額度'
      const n = readLimit(value, label, refs.minorUnits)
      if (typeof n === 'string') return n
      const amount = n === null ? '' : amountInputValue(n, refs.minorUnits)
      return { ...v, [cell.key]: amount }
    }
    case 'group':
      return takeGroup(v, value, refs.groups)
    case 'available':
      return v
    case 'autopay': {
      if (value === '' || value === NO_AUTOPAY) return { ...v, autopay: '' }
      const id = [...refs.payers].find(([, name]) => name === value)?.[0]
      return id ? { ...v, autopay: id } : `找不到可以扣款的帳戶「${value}」`
    }
    case 'lastFour':
      return value === '' || isLastFour(value)
        ? { ...v, lastFour: value }
        : LAST_FOUR_WRONG
  }
}

/** Whether nothing of a card's settings is filled in. */
export function cardBlank(v: CardValues): boolean {
  return ![
    v.statementDay,
    v.dueDay,
    v.limit,
    v.groupId,
    v.autopay,
    v.lastFour,
  ].some((text) => text.trim())
}

/**
 * The settings the values come to: null when nothing is filled in (only
 * the balance is kept), or why they are not complete.
 */
export function cardFromValues(
  v: CardValues,
  minorUnits: number,
): CardSettings | null | string {
  if (cardBlank(v)) return null
  if (!v.statementDay || !v.dueDay)
    return '信用卡設定：結帳日和繳款截止日都要填（或都不填）'
  const limits = limitsOf(v, minorUnits)
  if (typeof limits === 'string') return limits
  return {
    statementDay: Number(v.statementDay),
    dueDay: Number(v.dueDay),
    dueAfterStatement: v.dueAfter,
    ...limits,
    autopayAccountId: v.autopay || null,
    lastFour: v.lastFour || null,
  }
}
