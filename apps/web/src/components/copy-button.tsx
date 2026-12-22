import { CheckIcon, CopyIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { cn } from '#/lib/utils'

/** How long a copy button shows that it copied. */
export const COPIED_MS = 1500

/**
 * The copy button of a grid's line (a link to send): the mouse's way to
 * copy, as the grid's command is the keyboard's. `copied` changes each time
 * the line's link was copied, by either; the button then shows a check for
 * a moment.
 */
export function CopyButton({
  title,
  label = '複製',
  copied,
  onCopy,
  align = 'end',
}: {
  title: string
  label?: string
  /** At the cell's end, after its text (the default), or at its start when it is all the cell shows. */
  align?: 'start' | 'end'
  /** A new value (a count or a time) each time the link was copied. */
  copied: number
  onCopy: () => void
}) {
  const [shown, setShown] = useState(0)
  useEffect(() => {
    if (!copied) return
    setShown(copied)
    const timer = setTimeout(() => setShown(0), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])
  const done = shown !== 0

  return (
    <button
      type="button"
      tabIndex={-1}
      title={title}
      aria-live="polite"
      className={cn(
        align === 'end' && 'ml-auto',
        'flex shrink-0 items-center gap-1 text-xs transition-colors',
        done ? 'text-positive' : 'text-kraft-ink hover:text-foreground',
      )}
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onCopy()
      }}
    >
      {done ? (
        // Keyed by the copy, so a second copy plays it again.
        <span
          key={shown}
          className="flex items-center gap-1 duration-300 animate-in fade-in zoom-in-50"
        >
          <CheckIcon className="size-3.5" />
          已複製
        </span>
      ) : (
        <span className="flex items-center gap-1 duration-200 animate-in fade-in">
          <CopyIcon className="size-3.5" />
          {label}
        </span>
      )}
    </button>
  )
}
