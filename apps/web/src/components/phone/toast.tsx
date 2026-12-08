import { useEffect, useState } from 'react'
import { cn } from '#/lib/utils'

/**
 * A message shown for a few seconds above the phone's tab bar: what was
 * saved, or why something cannot be done there. Returns the element to
 * render and the function that says something.
 */
export function usePhoneToast(): [
  React.ReactNode,
  (message: string, tone?: 'info' | 'error') => void,
] {
  const [said, setSaid] = useState<{
    message: string
    tone: 'info' | 'error'
    at: number
  } | null>(null)
  useEffect(() => {
    if (!said) return
    const t = setTimeout(() => setSaid(null), 3500)
    return () => clearTimeout(t)
  }, [said])
  const node = said && (
    <div
      role={said.tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'pointer-events-none fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 rounded-lg border border-rule bg-popover px-4 py-2.5 text-sm shadow-lg',
        said.tone === 'error' && 'border-destructive/50 text-destructive',
      )}
    >
      {said.message}
    </div>
  )
  return [
    node,
    (message, tone = 'info') => setSaid({ message, tone, at: Date.now() }),
  ]
}
