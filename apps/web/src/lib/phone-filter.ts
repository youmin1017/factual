/**
 * The phone's filter of a register (ADR-234): the same query as the
 * desktop's filter bar (`query.ts`, ADR-194), made by tapping. What is
 * typed is its free words, every other word is a chip to take off; the
 * query's text is still what the address keeps. Pure, tested with node.
 */
import { parseQuery, queryWord } from './query.ts'
import type { Field, Query, Term } from './query.ts'

/** A field whose words are chips. */
type ChipField = Exclude<Field, 'text'>

export interface FilterChip {
  /** The word in the query, to take it off again. */
  word: string
  /** What it means, in the user's words. */
  label: string
}

export interface FilterParts {
  /** The free words, as the search field shows them. */
  text: string
  chips: Array<FilterChip>
  /** Why the query cannot be read; its text is all in `text` then. */
  error: string | null
}

/** Fields of which a query from the phone has one word at most. */
const SINGLE: ReadonlySet<Field> = new Set(['date', 'amt', 'kind', 'is'])

function termsOf(q: string): Array<Term> | null {
  const parsed: Query | { error: string } = parseQuery(q)
  return 'error' in parsed ? null : parsed.terms
}

function wordOf(t: Term): string {
  const word =
    t.field === 'text'
      ? /\s/.test(t.value)
        ? `"${t.value}"`
        : t.value
      : queryWord(t.field, t.value)
  return t.negate ? `-${word}` : word
}

const textOf = (terms: Array<Term>) => terms.map(wordOf).join(' ')

const isFree = (t: Term) => t.field === 'text' && !t.negate

const DATE_WORDS: Record<string, string | undefined> = {
  today: '今天',
  yesterday: '昨天',
  thismonth: '本月',
  lastmonth: '上個月',
  thisyear: '今年',
  lastyear: '去年',
}

function periodText(value: string): string {
  const word = DATE_WORDS[value.toLowerCase()]
  if (word) return word
  let m = /^(\d{4})$/.exec(value)
  if (m) return `${m[1]} 年`
  m = /^(\d{4})-?[qQ]([1-4])$/.exec(value)
  if (m) return `${m[1]} 年第 ${m[2]} 季`
  m = /^(\d{4})[-/](\d{1,2})$/.exec(value)
  if (m) return `${m[1]} 年 ${Number(m[2])} 月`
  return value.replaceAll('-', '/')
}

function dateText(value: string): string {
  const dots = value.indexOf('..')
  if (dots < 0) return periodText(value)
  const from = value.slice(0, dots)
  const to = value.slice(dots + 2)
  if (!to) return `${periodText(from)}起`
  if (!from) return `到${periodText(to)}`
  return `${periodText(from)}到${periodText(to)}`
}

function amountText(t: Term): string {
  if (!t.amount) return `金額 ${t.value}`
  const { op, value, signed } = t.amount
  const n = `${signed && value > 0 ? '+' : ''}${String(value).replace('-', '−')}`
  switch (op) {
    case '>':
      return `超過 ${n}`
    case '>=':
      return `${n} 以上`
    case '<':
      return `不到 ${n}`
    case '<=':
      return `${n} 以下`
    case '=':
      return `金額 ${n}`
  }
}

function labelOf(t: Term): string {
  switch (t.field) {
    case 'kind':
      return t.value === 'income' ? '收入' : '支出'
    case 'is':
      return t.value === 'review' ? '待確認' : t.value
    case 'date':
      return dateText(t.value)
    case 'amt':
      return amountText(t)
    case 'label':
      return `標籤 ${t.value}`
    case 'note':
      return `備註 ${t.value}`
    case 'inv': {
      const v = t.value.toLowerCase()
      return v === 'none' ? '沒有發票' : v === 'any' ? '有發票' : t.value
    }
    default:
      return t.value
  }
}

/** The query as the phone shows it: what is typed, and a chip per other word. */
export function filterParts(q: string): FilterParts {
  const parsed = parseQuery(q)
  if ('error' in parsed) return { text: q, chips: [], error: parsed.error }
  return {
    text: textOf(parsed.terms.filter(isFree)),
    chips: parsed.terms
      .filter((t) => !isFree(t))
      .map((t) => ({
        word: wordOf(t),
        label: t.negate ? `不含${labelOf(t)}` : labelOf(t),
      })),
    error: null,
  }
}

/** The query with other free words; a field typed among them is kept as one. */
export function withText(q: string, text: string): string {
  const kept = (termsOf(q) ?? []).filter((t) => !isFree(t))
  return [textOf(kept), text.trim()].filter(Boolean).join(' ')
}

/** Whether the query has the word. */
export function hasWord(q: string, field: ChipField, value: string): boolean {
  return (termsOf(q) ?? []).some(
    (t) => t.field === field && !t.negate && t.value === value,
  )
}

/**
 * The query with the word, or without it when it has it: another date,
 * amount or kind takes the place of the one before, another category or
 * account is one more to look in.
 */
export function toggleWord(q: string, field: ChipField, value: string): string {
  const terms = termsOf(q) ?? []
  if (hasWord(q, field, value))
    return textOf(
      terms.filter((t) => t.field !== field || t.negate || t.value !== value),
    )
  const kept = SINGLE.has(field)
    ? terms.filter((t) => t.field !== field)
    : terms
  return [textOf(kept), queryWord(field, value)].filter(Boolean).join(' ')
}

/** The query without a chip's word. */
export function dropWord(q: string, word: string): string {
  const terms = termsOf(q) ?? []
  const at = terms.findIndex((t) => wordOf(t) === word)
  return textOf(terms.filter((_, i) => i !== at))
}

/** The number typed as the whole search, offered as an amount to look for. */
export function typedAmount(text: string): string | null {
  const t = text.trim().replaceAll(',', '')
  return /^\d+(\.\d+)?$/.test(t) ? t : null
}
