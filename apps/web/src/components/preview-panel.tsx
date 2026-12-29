/**
 * The cursor's line in full (ADR-253, ADR-255): the foot of a list's own
 * frame, always as high, so nothing moves with the cursor and a long one
 * scrolls. Its text can be selected with the mouse. Give it the line's id as
 * its `key`, so that each is read from its beginning.
 */
export function PreviewPanel({
  label,
  title,
  facts,
  onMouseDown,
  children,
}: {
  label: string
  title: React.ReactNode
  /** Small, at the right of the title; empty ones are left out. */
  facts: Array<string | false | null | undefined>
  onMouseDown?: (e: React.MouseEvent) => void
  children: React.ReactNode
}) {
  return (
    <section
      aria-label={label}
      onMouseDown={onMouseDown}
      className="h-34 shrink-0 cursor-text overflow-y-auto border-t border-rule bg-card px-4 py-2 text-sm leading-relaxed"
    >
      <div className="flex items-baseline justify-between gap-x-6">
        <span className="min-w-0 font-medium break-words">{title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {facts.filter(Boolean).join(' · ')}
        </span>
      </div>
      {children}
    </section>
  )
}
