// Cards sharing a credit limit (額度群組, ADR-248) are listed together
// (ADR-252). The server lists the accounts so (`ListAccounts`); here is what
// the pages make of it: the groups the sidebar and the phone fold their
// cards under, the runs the accounts page draws a head over, and the order
// its lines keep while they are moved. Pure, tested with node.

import type { Account } from './accounts'

/** Accounts shown under one head: cards sharing a limit. */
export interface CardGroup<T> {
  id: string
  name: string
  accounts: Array<T>
}

/**
 * The accounts as they are listed: each by itself, or two or more cards of
 * a limit group as one, where the first of them is.
 */
export function withCardGroups<T extends Pick<Account, 'card'>>(
  accounts: Array<T>,
): Array<T | CardGroup<T>> {
  const groups = new Map<string, Array<T>>()
  for (const a of accounts) {
    const id = a.card?.limitGroupId
    if (id) groups.set(id, [...(groups.get(id) ?? []), a])
  }
  return accounts.flatMap((a): Array<T | CardGroup<T>> => {
    const id = a.card?.limitGroupId
    const together = id ? (groups.get(id) ?? []) : []
    if (!id || together.length < 2) return [a]
    if (together[0] !== a) return []
    return [{ id, name: a.card?.limitGroupName ?? '', accounts: together }]
  })
}

export function isCardGroup<T extends object>(
  x: T | CardGroup<T>,
): x is CardGroup<T> {
  return 'accounts' in x
}

/** Adjacent lines of one group, by index. */
export interface GroupRun {
  id: string
  from: number
  to: number
}

/**
 * Where two or more lines of a group stand next to each other, by the index
 * of each. A card just put in a group elsewhere is not among them until it
 * is saved, which lists it there.
 */
export function groupRuns<T>(
  lines: Array<T>,
  groupOf: (line: T) => string | null,
): Map<number, GroupRun> {
  const runs = new Map<number, GroupRun>()
  let from = 0
  while (from < lines.length) {
    const id = groupOf(lines[from])
    let to = from
    while (id && to + 1 < lines.length && groupOf(lines[to + 1]) === id) to++
    if (id && to > from)
      for (let i = from; i <= to; i++) runs.set(i, { id, from, to })
    from = to + 1
  }
  return runs
}

/**
 * The lines with each group's together again after some were put elsewhere.
 * A group goes where its moved line went; one that others were moved into is
 * passed by whole, in the direction they moved (`dir`, 1 down).
 */
export function keepTogether<T extends { id: string }>(
  lines: Array<T>,
  groupOf: (line: T) => string | null,
  moved: ReadonlySet<string> = new Set(),
  dir: 1 | -1 = 1,
): Array<T> {
  const members = new Map<string, Array<T>>()
  for (const l of lines) {
    const id = groupOf(l)
    if (id) members.set(id, [...(members.get(id) ?? []), l])
  }
  /** The line each group stands where. */
  const place = new Map(
    [...members].map(([id, group]) => {
      const own = group.filter((l) => moved.has(l.id))
      return [
        id,
        own.length > 0 ? own.at(dir > 0 ? -1 : 0) : group.at(dir > 0 ? 0 : -1),
      ]
    }),
  )
  return lines.flatMap((l) => {
    const id = groupOf(l)
    if (!id) return [l]
    return place.get(id) === l ? (members.get(id) ?? []) : []
  })
}
