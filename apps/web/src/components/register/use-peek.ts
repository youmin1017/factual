import { useEffect, useState } from 'react'

/**
 * The line whose cut-off cell K shows in the popover hovering it does
 * (ADR-231), by its key; null for none. It goes when the mouse moves, and
 * at the next key, which the grid clears itself.
 */
export function usePeek() {
  const [peek, setPeek] = useState<string | null>(null)
  useEffect(() => {
    if (peek === null) return
    const close = () => setPeek(null)
    window.addEventListener('pointermove', close, { once: true })
    window.addEventListener('pointerdown', close, { once: true })
    return () => {
      window.removeEventListener('pointermove', close)
      window.removeEventListener('pointerdown', close)
    }
  }, [peek])
  return [peek, setPeek] as const
}
