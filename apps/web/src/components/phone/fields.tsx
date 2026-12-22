import { ChevronRightIcon } from 'lucide-react'
import { useId } from 'react'
import { Button } from '#/components/ui/button'
import { Switch } from '#/components/ui/switch'
import { cn } from '#/lib/utils'

/**
 * The lines of the phone's forms (ADR-234): what is asked on the left, its
 * value on the right, the whole line to tap. A text is typed in its line; a
 * choice, an amount or a date opens a sheet of its own.
 */
const lineClass =
  'flex min-h-13 w-full items-center gap-3 border-b border-rule px-4 text-left'

/** Lines that belong together, under a name. */
export function FieldGroup({
  title,
  note,
  children,
}: {
  title?: string
  /** Said under the lines, in small grey text. */
  note?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="pb-2">
      {title && (
        <h3 className="px-4 pt-4 pb-1.5 text-xs font-medium text-muted-foreground">
          {title}
        </h3>
      )}
      <div className="border-t border-rule">{children}</div>
      {note && (
        <p className="px-4 pt-2 text-xs leading-relaxed text-muted-foreground">
          {note}
        </p>
      )}
    </section>
  )
}

/** A value picked elsewhere: a tap opens where. */
export function FieldButton({
  icon,
  label,
  value,
  placeholder = '選擇',
  flagged = false,
  disabled = false,
  onClick,
}: {
  icon?: React.ReactNode
  label: string
  /** What is chosen; nothing shows the placeholder. */
  value?: React.ReactNode
  placeholder?: string
  /** It is what keeps the form from being saved. */
  flagged?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  const empty = value === undefined || value === null || value === ''
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-invalid={flagged || undefined}
      className={cn(
        lineClass,
        'active:bg-accent disabled:opacity-60',
        flagged && 'bg-destructive/10',
      )}
    >
      {icon && (
        <span
          className={cn(
            'shrink-0 text-muted-foreground [&>svg]:size-4.5',
            flagged && 'text-destructive',
          )}
        >
          {icon}
        </span>
      )}
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-right',
          empty && 'text-muted-foreground/70',
        )}
      >
        {empty ? placeholder : value}
      </span>
      {!disabled && (
        <ChevronRightIcon className="-mr-1 size-4 shrink-0 text-muted-foreground/60" />
      )}
    </button>
  )
}

/** A text typed in its line. */
export function FieldInput({
  icon,
  label,
  flagged = false,
  className,
  ...props
}: Omit<React.ComponentProps<'input'>, 'id'> & {
  icon?: React.ReactNode
  label: string
  flagged?: boolean
}) {
  const id = useId()
  return (
    <div
      className={cn(
        lineClass,
        'focus-within:bg-accent/40',
        flagged && 'bg-destructive/10',
      )}
    >
      {icon && (
        <span className="shrink-0 text-muted-foreground [&>svg]:size-4.5">
          {icon}
        </span>
      )}
      <label htmlFor={id} className="shrink-0 text-sm text-muted-foreground">
        {label}
      </label>
      <input
        id={id}
        autoComplete="off"
        aria-invalid={flagged || undefined}
        className={cn(
          // 16px, or iOS zooms the page in when it is typed in.
          'h-13 min-w-0 flex-1 bg-transparent text-right text-base outline-none placeholder:text-muted-foreground/70 disabled:opacity-60',
          className,
        )}
        {...props}
      />
    </div>
  )
}

/** A yes or no. */
export function FieldSwitch({
  icon,
  label,
  detail,
  checked,
  disabled,
  onChange,
}: {
  icon?: React.ReactNode
  label: string
  /** What yes means, under the label. */
  detail?: React.ReactNode
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  const id = useId()
  return (
    <div className={cn(lineClass, 'py-2')}>
      {icon && (
        <span className="shrink-0 text-muted-foreground [&>svg]:size-4.5">
          {icon}
        </span>
      )}
      <label htmlFor={id} className="min-w-0 flex-1">
        <span className="block text-sm">{label}</span>
        {detail && (
          <span className="block text-xs leading-snug text-muted-foreground">
            {detail}
          </span>
        )}
      </label>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </div>
  )
}

/** One of a few choices, all in view. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  className,
}: {
  label: string
  value: T
  options: Array<{ value: T; label: React.ReactNode }>
  onChange: (value: T) => void
  disabled?: boolean
  className?: string
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn('flex rounded-lg bg-muted p-0.5 text-sm', className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex h-9 min-w-0 flex-1 items-center justify-center rounded-md px-3 text-muted-foreground disabled:opacity-60',
            value === o.value &&
              'bg-background font-medium text-foreground shadow-sm',
          )}
        >
          <span className="truncate">{o.label}</span>
        </button>
      ))}
    </div>
  )
}

/** Why the form was not saved. */
export function FormError({ children }: { children: React.ReactNode }) {
  if (!children) return null
  return (
    <p role="alert" className="px-4 py-2 text-sm text-destructive">
      {children}
    </p>
  )
}

/** The form's 儲存, in view however long the form is, and why it was not saved. */
export function SaveBar({
  problem,
  busy,
  label = '儲存',
  onSave,
}: {
  problem?: React.ReactNode
  busy: boolean
  label?: string
  onSave: () => void
}) {
  return (
    <div className="sticky bottom-0 z-10 border-t border-rule bg-card px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
      <FormError>{problem}</FormError>
      <Button
        className="h-12 w-full text-base"
        disabled={busy}
        onClick={onSave}
      >
        {busy ? '儲存中…' : label}
      </Button>
    </div>
  )
}
