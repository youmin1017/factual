import { useSyncExternalStore } from 'react'
import type { Key } from './keymap'

/**
 * What the editor tells the status line: its mode and how many rows are not
 * saved yet. `null` when no editor is on the page.
 */
export interface EditorStatus {
  mode: 'normal' | 'visual' | 'insert' | 'command'
  dirty: number
  /** Standard mode (ADR-155): no Vim mode to show. */
  standard?: boolean
}

let current: EditorStatus | null = null
const listeners = new Set<() => void>()

export function setEditorStatus(next: EditorStatus | null): void {
  if (
    current === next ||
    (current &&
      next &&
      current.mode === next.mode &&
      current.dirty === next.dirty &&
      current.standard === next.standard)
  ) {
    return
  }
  current = next
  for (const listener of listeners) listener()
}

/**
 * The editors on the page that take keys (`useKeyFeed`), the one opened
 * last at the end: a key's hint and the status line press keys in it.
 */
const feeds: Array<(keys: Array<Key>) => void> = []

export function addKeyFeed(feed: (keys: Array<Key>) => void): () => void {
  feeds.push(feed)
  return () => {
    feeds.splice(feeds.indexOf(feed), 1)
  }
}

/** Presses keys in the editor on the page, as if typed (Vim mode). */
export function pressKeys(keys: Array<Key>): void {
  feeds.at(-1)?.(keys)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useEditorStatus(): EditorStatus | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  )
}
