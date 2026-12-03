import { useQuery } from '@tanstack/react-query'
import { useMemo, useSyncExternalStore } from 'react'
import { $api } from './api'
import { emptyKeymap, parseKeymap } from './keymap'
import type { Keymap } from './keymap'

export function preferencesQuery() {
  return $api.queryOptions('get', '/me/preferences')
}

/**
 * The user's editor key mappings (ADR-070). Lines with errors are skipped;
 * the profile page shows them.
 */
export function useKeymap(): Keymap {
  const { data } = useQuery(preferencesQuery())
  const text = data?.editorKeymap ?? ''
  return useMemo(() => (text ? parseKeymap(text).keymap : emptyKeymap), [text])
}

/** How the grids are edited (ADR-154), as the user chose it. */
export type EditorMode = 'auto' | 'vim' | 'standard'

const coarse = '(pointer: coarse)'

function subscribePointer(onChange: () => void) {
  const mql = window.matchMedia(coarse)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

/**
 * Whether the grids work in standard mode here (ADR-154, ADR-155): an
 * action bar, taps and ordinary keys instead of Vim keys. `auto` is
 * standard where the primary pointer is coarse (a touch screen).
 */
export function useStandardMode(): boolean {
  const { data } = useQuery(preferencesQuery())
  const touch = useSyncExternalStore(
    subscribePointer,
    () => window.matchMedia(coarse).matches,
    () => false,
  )
  const mode = data?.editorMode ?? 'auto'
  return mode === 'standard' || (mode === 'auto' && touch)
}
