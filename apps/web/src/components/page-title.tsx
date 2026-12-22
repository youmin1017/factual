import { InfoIcon } from 'lucide-react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#/components/ui/tooltip'

/**
 * How a page works, behind an ⓘ beside its title rather than as a
 * paragraph under it (the keys are also in the page's `?` reference).
 */
export function InfoHint({
  label,
  children,
}: {
  /** What the button says to a screen reader. */
  label: string
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className="rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
        >
          <InfoIcon className="size-4" />
        </button>
      </TooltipTrigger>
      {/* Beside the icon, from its top: above the title it is cramped. */}
      <TooltipContent
        side="right"
        align="start"
        sideOffset={6}
        className="max-w-md py-2 leading-relaxed"
      >
        {children}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * A page's title, with how it works in an ⓘ beside it. A page the phone
 * shows as it is (ADR-234) has its title in the bar above, and says how it
 * works in full: a touch opens no tooltip.
 */
export function PageTitle({
  title,
  hint,
}: {
  title: React.ReactNode
  hint?: React.ReactNode
}) {
  return (
    <>
      <div className="hidden items-center gap-2 md:flex">
        <h1 className="text-2xl font-semibold">{title}</h1>
        {hint && <InfoHint label="這一頁怎麼用">{hint}</InfoHint>}
      </div>
      {hint && (
        <p className="text-sm leading-relaxed text-muted-foreground md:hidden">
          {hint}
        </p>
      )}
    </>
  )
}
