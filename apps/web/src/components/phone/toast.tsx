import { useEffect, useRef, useSyncExternalStore } from 'react'
import { openSheets, useOpenSheets } from '#/components/phone/sheet-stack'
import { cn } from '#/lib/utils'

/**
 * What the phone says after a change (ADR-156, ADR-234): what was saved,
 * why something cannot be done, and for a deletion a way to take it back.
 */
interface Said {
  message: string
  tone: 'info' | 'error'
  action?: { label: string; run: () => void }
  at: number
}

let said: Said | null = null
/** Said this long before a sheet opens, it is about what came before. */
const OLD_MS = 400
const listeners = new Set<() => void>()

function put(next: Said | null) {
  said = next
  for (const l of listeners) l()
}

/** Says something above the tab bar for a few seconds. */
export function say(
  message: string,
  tone: 'info' | 'error' = 'info',
  action?: Said['action'],
) {
  put({ message, tone, action, at: Date.now() })
}

/**
 * What someone else did. Not while a sheet is open, whose head it would
 * cover: it waits under 更多 with the other notifications.
 */
export function sayNews(message: string) {
  if (openSheets() === 0) say(message)
}

/** Takes away what is still said. */
export function hush() {
  if (said) put(null)
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

/** Where the messages show: above the tab bar, or at the top over a sheet. */
export function PhoneToaster() {
  const now = useSyncExternalStore(
    subscribe,
    () => said,
    () => null,
  )
  const sheets = useOpenSheets()
  useEffect(() => {
    if (!now) return
    const t = setTimeout(() => put(null), now.action ? 6000 : 3500)
    return () => clearTimeout(t)
  }, [now])
  // A sheet opened after it was said would have it over its head.
  const before = useRef(sheets)
  useEffect(() => {
    if (sheets > before.current && said && Date.now() - said.at > OLD_MS)
      put(null)
    before.current = sheets
  }, [sheets])
  if (!now) return null
  const action = sheets === 0 ? now.action : undefined
  return (
    <div
      key={now.at}
      role={now.tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'pointer-events-none fixed inset-x-3 z-[60] flex min-h-11 items-center gap-3 rounded-xl border border-rule bg-popover px-4 py-2 text-sm shadow-lg duration-200 animate-in fade-in',
        sheets > 0
          ? 'top-[calc(0.75rem+env(safe-area-inset-top))] slide-in-from-top-2'
          : 'bottom-[calc(4.75rem+env(safe-area-inset-bottom))] slide-in-from-bottom-2',
        now.tone === 'error' && 'border-destructive/50 text-destructive',
      )}
    >
      <span className="min-w-0 flex-1 break-words">{now.message}</span>
      {action && (
        <button
          type="button"
          onClick={() => {
            put(null)
            action.run()
          }}
          className="pointer-events-auto -my-1 -mr-2 shrink-0 rounded-md px-3 py-2 font-medium text-kraft-ink active:bg-accent"
        >
          {action.label}
        </button>
      )}
    </div>
  )
}
