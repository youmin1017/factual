import { useSyncExternalStore } from 'react'

/**
 * The sheets open on the phone, the last one on top (ADR-234), so that the
 * phone's back gesture closes the top one instead of leaving the page.
 */
const stack: Array<{ close: () => void }> = []
const listeners = new Set<() => void>()

function changed() {
  for (const l of listeners) l()
}

/** Puts a sheet on top while it is open; the function takes it off again. */
export function openedSheet(close: () => void): () => void {
  const sheet = { close }
  stack.push(sheet)
  changed()
  return () => {
    const i = stack.indexOf(sheet)
    if (i >= 0) stack.splice(i, 1)
    changed()
  }
}

/** Closes the sheet on top; false when none is open. */
export function closeTopSheet(): boolean {
  const top = stack.at(-1)
  if (!top) return false
  top.close()
  return true
}

/** How many sheets are open now. */
export const openSheets = () => stack.length

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

/** How many sheets are open, as it changes. */
export function useOpenSheets(): number {
  return useSyncExternalStore(subscribe, openSheets, () => 0)
}
