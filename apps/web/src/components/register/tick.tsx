import { CheckIcon } from 'lucide-react'
import { cn } from '#/lib/utils'

/**
 * A yes/no cell's mark, which a click switches in either mode (`clickOf`).
 * Unticked it shows an empty box while the mouse is on the line, so there is
 * something to click; not where it cannot be switched.
 */
export function Tick({
  on,
  can = true,
  label,
  className,
}: {
  on: boolean
  can?: boolean
  /** What being ticked says, for screen readers. */
  label: string
  className?: string
}) {
  if (!on && !can) return null
  return (
    <span
      data-tick={can ? '' : undefined}
      className="flex size-6 items-center justify-center"
    >
      {on ? (
        <CheckIcon
          className={cn('size-4 text-foreground', className)}
          aria-label={label}
        />
      ) : (
        <span
          aria-hidden
          className="size-3.5 rounded-[3px] border border-muted-foreground/50 opacity-0 in-[:root:not([data-keys])_[data-line]:hover]:opacity-100"
        />
      )}
    </span>
  )
}
