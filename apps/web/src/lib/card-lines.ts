import { amountInputValue, parseAmount } from './money.ts'
import type { CardSettings } from './accounts.ts'
import type { Option } from './form.ts'

// A credit card's statement settings as lines of the accounts grid, under
// the card's line, as a loan's terms are (ADR-110, ADR-117): two settings
// to a line, edited with i like any cell; the account it is paid from is
// picked from the completion list, as is how its due date is counted: a
// day of the month or a number of days after the statement day (ADR-148).
// The number's last four digits, which the bank's notifications name the
// card by, are the last line (ADR-245).
// Kept as text while edited, so a card can be half filled in until :w.
// Pure, tested.

export type CardCellKey =
  | 'statementDay'
  | 'dueBasis'
  | 'dueDay'
  | 'limit'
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
  limit: string
  /** The account it is paid from; '' for none. */
  autopay: string
  /** The card number's last four digits; '' for not given. */
  lastFour: string
}

export interface CardRefs {
  /** Accounts a card can be paid from, by id. */
  payers: Map<string, string>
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
        { key: 'limit', label: '信用額度' },
        { key: 'autopay', label: '自動扣繳' },
      ],
    },
    { cells: [{ key: 'lastFour', label: '卡號末四碼' }] },
  ]
}

export function cardValuesOf(
  card: CardSettings | null,
  minorUnits: number,
): CardValues {
  return {
    statementDay: card ? String(card.statementDay) : '',
    dueAfter: card?.dueAfterStatement ?? false,
    dueDay: card ? String(card.dueDay) : '',
    limit:
      card?.creditLimit != null
        ? amountInputValue(card.creditLimit, minorUnits)
        : '',
    autopay: card?.autopayAccountId ?? '',
    lastFour: card?.lastFour ?? '',
  }
}

const NO_AUTOPAY = '不扣繳'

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
    case 'autopay':
      return v.autopay ? (refs.payers.get(v.autopay) ?? '') : NO_AUTOPAY
    case 'lastFour':
      return v.lastFour
  }
}

/** What an empty cell says, in the muted colour. */
export function cardCellPlaceholder(v: CardValues, cell: CardCell): string {
  switch (cell.key) {
    case 'limit':
    case 'lastFour':
      return '不填'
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
  if (cell.key === 'limit') return 'amount'
  return cell.key === 'autopay' || cell.key === 'dueBasis' ? null : 'number'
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
    case 'limit': {
      if (value === '') return { ...v, limit: '' }
      const n = parseAmount(value, refs.minorUnits)
      if (n === null || n < 0) return '信用額度的金額不對，例如 100000'
      return { ...v, limit: amountInputValue(n, refs.minorUnits) }
    }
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

/**
 * The settings the values come to: null when nothing is filled in (only
 * the balance is kept), or why they are not complete.
 */
export function cardFromValues(
  v: CardValues,
  minorUnits: number,
): CardSettings | null | string {
  if (!v.statementDay && !v.dueDay && !v.limit && !v.autopay && !v.lastFour)
    return null
  if (!v.statementDay || !v.dueDay)
    return '信用卡設定：結帳日和繳款截止日都要填（或都不填）'
  const creditLimit = v.limit === '' ? null : parseAmount(v.limit, minorUnits)
  return {
    statementDay: Number(v.statementDay),
    dueDay: Number(v.dueDay),
    dueAfterStatement: v.dueAfter,
    creditLimit,
    autopayAccountId: v.autopay || null,
    lastFour: v.lastFour || null,
  }
}
