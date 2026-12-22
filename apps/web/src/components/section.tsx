import { useRef, useState } from 'react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#/components/ui/tooltip'
import { cn } from '#/lib/utils'

/**
 * The page heading with an optional action on the right. On the phone the
 * page's own bar says the title (ADR-234).
 */
export function PageHeader({
  title,
  children,
}: {
  title: string
  children?: React.ReactNode
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-4 md:border-b md:pb-4',
        !children && 'max-md:hidden',
      )}
    >
      <h1 className="hidden text-2xl font-semibold md:block">{title}</h1>
      {children}
    </div>
  )
}

/**
 * One part of a settings page: what it is on the left, the controls on the
 * right, a rule between parts. Parts stack on narrow screens.
 */
export function Section({
  title,
  description,
  stacked,
  brief,
  children,
}: {
  title: string
  description?: React.ReactNode
  /** The controls under the title, the page's whole width (a wide table). */
  stacked?: boolean
  /**
   * The title, the description on one grey line under it (all of it in a
   * tooltip when it does not fit), then the controls: for a setting.
   */
  brief?: boolean
  children: React.ReactNode
}) {
  if (brief && !stacked) {
    return (
      <section className="space-y-3 border-b py-6 last:border-b-0 max-md:first-of-type:pt-0">
        <div className="min-w-0 space-y-0.5">
          <h2 className="font-medium">{title}</h2>
          {description && <OneLine>{description}</OneLine>}
        </div>
        <div className="min-w-0">{children}</div>
      </section>
    )
  }
  return (
    <section
      className={cn(
        'grid gap-x-10 gap-y-4 border-b py-8 last:border-b-0 max-md:py-6 max-md:first-of-type:pt-0',
        !stacked && 'md:grid-cols-[14rem_1fr]',
      )}
    >
      <div className="space-y-1">
        <h2 className="font-medium">{title}</h2>
        {description && (
          <p className="text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

/** Grey text on one line; a tooltip shows all of it when it is cut off. */
function OneLine({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        const el = ref.current
        setOpen(next && !!el && el.scrollWidth > el.clientWidth)
      }}
    >
      <TooltipTrigger asChild>
        <p
          ref={ref}
          // A touch opens no tooltip: the phone shows all of it.
          className="text-sm text-muted-foreground md:truncate"
          // Keyboard users reach the whole text too.
          tabIndex={0}
        >
          {children}
        </p>
      </TooltipTrigger>
      <TooltipContent className="max-w-md text-sm leading-relaxed">
        {children}
      </TooltipContent>
    </Tooltip>
  )
}
