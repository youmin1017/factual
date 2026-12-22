import { Link, useCanGoBack, useRouter } from '@tanstack/react-router'
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  InfoIcon,
} from 'lucide-react'
import { useState } from 'react'
import { BottomSheet } from '#/components/phone/bottom-sheet'
import { apiErrorMessage } from '#/lib/apiError'
import { cn } from '#/lib/utils'
import type { LinkProps } from '@tanstack/react-router'

/** The scrolling part of a phone page, which a tap on its own tab takes to the top. */
export const PAGE_SCROLLER = 'phone-page'

/**
 * A page of the phone (ADR-234): one bar with the title and the page's
 * buttons, what stays in view under it, the part that scrolls, and what
 * stays above the tab bar. Pages opened from another have a way back.
 */
export function PhonePage({
  title,
  back,
  hint,
  actions,
  header,
  footer,
  children,
  bodyClassName,
}: {
  /** A text, or a button that switches what the page shows. */
  title: React.ReactNode
  /** The page above this one, gone to when there is no page to go back to. */
  back?: Pick<LinkProps, 'to' | 'params'>
  /** How the page works, behind an ⓘ. */
  hint?: React.ReactNode
  actions?: React.ReactNode
  header?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
  bodyClassName?: string
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b border-rule bg-background pt-[env(safe-area-inset-top)]">
        <div
          className={cn(
            'flex h-12 items-center gap-1 pr-1',
            back ? 'pl-1' : 'pl-4',
          )}
        >
          {back && <BackButton back={back} />}
          <h1 className="flex min-w-0 flex-1 items-center gap-2 text-lg font-semibold">
            {typeof title === 'string' ? (
              <span className="truncate">{title}</span>
            ) : (
              title
            )}
            {hint && <Hint title={title}>{hint}</Hint>}
          </h1>
          {actions}
        </div>
        {header}
      </header>
      <div
        data-scroll-restoration-id={PAGE_SCROLLER}
        className={cn(
          'min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6',
          bodyClassName,
        )}
      >
        {children}
      </div>
      {footer}
    </div>
  )
}

/** How a page works: an ⓘ, tapped to read it (a tooltip needs a mouse). */
function Hint({
  title,
  children,
}: {
  title: React.ReactNode
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        aria-label="這一頁怎麼用"
        onClick={() => setOpen(true)}
        className="-m-2 flex size-9 shrink-0 items-center justify-center text-muted-foreground"
      >
        <InfoIcon className="size-4" />
      </button>
      <BottomSheet open={open} onOpenChange={setOpen} title={title}>
        <div className="px-4 pb-6 text-sm leading-relaxed text-muted-foreground">
          {children}
        </div>
      </BottomSheet>
    </>
  )
}

function BackButton({ back }: { back: Pick<LinkProps, 'to' | 'params'> }) {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  return (
    <button
      type="button"
      aria-label="返回"
      onClick={() => {
        if (canGoBack) router.history.back()
        else void router.navigate({ ...back, replace: true })
      }}
      className="flex size-11 shrink-0 items-center justify-center rounded-full active:bg-accent"
    >
      <ChevronLeftIcon className="size-6" />
    </button>
  )
}

/** A button in the page's bar: an icon with a name for screen readers. */
export function BarButton({
  label,
  className,
  children,
  ...props
}: React.ComponentProps<'button'> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        'relative flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-accent disabled:opacity-40 [&>svg]:size-5',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  )
}

/**
 * The name of a part of a list; it stays in view while the part scrolls. Its
 * ground is solid: a blurred one is drawn again at every step of a scroll,
 * which flickers on a phone.
 */
export function ListHeading({
  children,
  end,
  className,
}: {
  children: React.ReactNode
  /** At the end of the line: the part's total. */
  end?: React.ReactNode
  className?: string
}) {
  return (
    <h2
      className={cn(
        'sticky top-0 z-10 flex items-baseline justify-between gap-3 bg-background px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground',
        className,
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
      {end}
    </h2>
  )
}

export const rowClass =
  'flex min-h-13 w-full items-center gap-3 border-b border-rule px-4 py-2 text-left active:bg-accent disabled:opacity-50'

/** What a line of a list says: a name, a smaller line under it, a value at the end. */
export function RowText({
  icon,
  label,
  detail,
  value,
  chevron = false,
}: {
  icon?: React.ReactNode
  label: React.ReactNode
  detail?: React.ReactNode
  value?: React.ReactNode
  chevron?: boolean
}) {
  return (
    <>
      {icon && (
        <span className="shrink-0 text-muted-foreground [&>svg]:size-5">
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {detail && (
          <span className="block truncate text-xs text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
      {value !== undefined && (
        <span className="max-w-[60%] shrink-0 truncate text-sm text-muted-foreground">
          {value}
        </span>
      )}
      {chevron && (
        <ChevronRightIcon className="-mr-1 size-4 shrink-0 text-muted-foreground/60" />
      )}
    </>
  )
}

/** A line of a list that opens a page. */
export function RowLink({
  to,
  params,
  search,
  ...text
}: Pick<LinkProps, 'to' | 'params' | 'search'> &
  React.ComponentProps<typeof RowText>) {
  return (
    <Link to={to} params={params} search={search} className={rowClass}>
      <RowText chevron {...text} />
    </Link>
  )
}

/** A line of a list that does something here. */
export function RowButton({
  onClick,
  disabled,
  className,
  ...text
}: {
  onClick: () => void
  disabled?: boolean
  className?: string
} & React.ComponentProps<typeof RowText>) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(rowClass, className)}
    >
      <RowText {...text} />
    </button>
  )
}

/** Choices beside each other, one of them chosen: a list's filter. */
export function Chips<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T
  options: Array<{ value: T; label: React.ReactNode }>
  onChange: (value: T) => void
  label: string
  className?: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn('no-scrollbar flex gap-2 overflow-x-auto', className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-rule px-3 text-sm text-muted-foreground active:bg-accent',
            value === o.value &&
              'border-kraft/60 bg-kraft/15 font-medium text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A list line that is ticked or not. */
export function Tick({ on }: { on: boolean }) {
  return (
    <CheckIcon
      aria-hidden
      className={cn('size-5 shrink-0 text-kraft-ink', !on && 'invisible')}
    />
  )
}

/** While a page's data loads: lines where the list will be. */
export function LoadingRows({ rows = 7 }: { rows?: number }) {
  return (
    <div role="status" aria-label="載入中">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="flex h-14 items-center justify-between border-b border-rule px-4"
        >
          <span
            className="h-3.5 animate-pulse rounded bg-muted"
            style={{ width: `${34 + ((i * 17) % 28)}%` }}
          />
          <span className="h-3.5 w-14 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  )
}

/** A page whose data did not come. */
export function PageError({ error }: { error: unknown }) {
  return (
    <p className="px-4 py-8 text-sm text-destructive" role="alert">
      {apiErrorMessage(error)}
    </p>
  )
}

/** A list with nothing in it: why, and what to do. */
export function Empty({
  children,
  action,
}: {
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-4 px-8 py-14 text-center text-sm leading-relaxed text-muted-foreground">
      <p>{children}</p>
      {action}
    </div>
  )
}
