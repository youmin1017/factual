import { useSyncExternalStore } from 'react'

const PHONE = '(max-width: 767px)'

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(PHONE)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

/**
 * Whether the app shows the phone's pages (ADR-156): below 768px. Known at
 * the first drawing, so a phone never flashes the desktop's page.
 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(PHONE).matches,
    () => false,
  )
}
