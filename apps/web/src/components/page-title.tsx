import { Link } from '@tanstack/react-router'
import { InfoIcon } from 'lucide-react'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#/components/ui/tooltip'
import type { LinkProps } from '@tanstack/react-router'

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
 * The head of a page with a grid (ADR-235), the same on every one so the
 * title, the filter and the figures are where they were on the last page:
 * the title with how it works in an ⓘ and a line under it, then the filter
 * (`children`), and what the page comes to at the right. On a narrow page
 * the filter goes under them. A page the phone shows as it is (ADR-234)
 * has its title in the bar above, and says how it works in full: a touch
 * opens no tooltip.
 */
export function PageHead({
  title,
  hint,
  sub,
  parent,
  actions,
  figures,
  children,
}: {
  title: React.ReactNode
  hint?: React.ReactNode
  /** One grey line under the title. */
  sub?: React.ReactNode
  /** The list this page's subject is in, before the title. */
  parent?: { label: string; to: LinkProps['to'] }
  /** Controls that say what the page shows, beside the title. */
  actions?: React.ReactNode
  /** `Figure`s. */
  figures?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <div className="@container shrink-0">
      <header className="flex flex-wrap items-start gap-x-8 gap-y-2.5">
        <div className="hidden min-w-0 md:block">
          <div className="flex min-w-0 items-center gap-2">
            {parent && (
              <>
                <Link
                  to={parent.to}
                  className="shrink-0 rounded-sm text-2xl leading-8 text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground"
                >
                  {parent.label}
                </Link>
                <span
                  aria-hidden
                  className="text-2xl leading-8 text-muted-foreground/50"
                >
                  /
                </span>
              </>
            )}
            <h1 className="truncate text-2xl leading-8 font-semibold">
              {title}
            </h1>
            {hint && <InfoHint label="這一頁怎麼用">{hint}</InfoHint>}
            {actions && (
              <div className="flex shrink-0 flex-wrap items-center gap-1">
                {actions}
              </div>
            )}
          </div>
          {sub && (
            <div className="mt-0.5 text-sm text-muted-foreground">{sub}</div>
          )}
        </div>
        {hint && (
          <p className="text-sm leading-relaxed text-muted-foreground md:hidden">
            {hint}
          </p>
        )}
        {children && (
          <div className="order-last w-full min-w-0 self-center @4xl:order-none @4xl:w-auto @4xl:max-w-2xl @4xl:flex-1">
            {children}
          </div>
        )}
        {figures && (
          <dl className="ml-auto flex shrink-0 gap-7 text-right max-md:ml-0">
            {figures}
          </dl>
        )}
      </header>
    </div>
  )
}

/** One of the page's figures: what it is over the amount. */
export function Figure({
  label,
  title,
  children,
}: {
  label: React.ReactNode
  /** How it is worked out. */
  title?: string
  children: React.ReactNode
}) {
  return (
    <div title={title}>
      <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
      <dd className="text-lg leading-7">{children}</dd>
    </div>
  )
}
