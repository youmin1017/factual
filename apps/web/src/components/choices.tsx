import { cn } from '#/lib/utils'

/** A few choices side by side, one of them in force, as the budget page's. */
export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
  onDone,
}: {
  label: string
  value: T
  options: Array<{ value: T; label: string }>
  onChange: (value: T) => void
  /** The keys go back to the grid. */
  onDone: () => void
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex items-center rounded-md border border-rule text-sm"
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => {
            if (o.value !== value) onChange(o.value)
            onDone()
          }}
          className={cn(
            'h-7.5 px-3 text-muted-foreground outline-none first:rounded-l-md last:rounded-r-md hover:text-foreground focus-visible:bg-kraft/20',
            value === o.value && 'bg-accent text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}
