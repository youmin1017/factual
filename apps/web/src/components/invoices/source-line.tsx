import { Link } from '@tanstack/react-router'
import { sourceText } from '#/lib/invoices'
import { cn } from '#/lib/utils'
import type { InvoiceSource } from '#/lib/invoices'

/** Whether 發票存摺 is connected, until when and when it was last read (ADR-212). */
export function SourceLine({
  source,
  className,
}: {
  source: InvoiceSource
  className?: string
}) {
  const [text, tone] = sourceText(source, new Date())
  return (
    <p
      className={cn(
        'text-sm',
        tone === 'error' ? 'text-destructive' : 'text-muted-foreground',
        className,
      )}
    >
      {text}
      <Link
        to="/settings/invoices"
        className="ml-2 text-foreground underline-offset-4 hover:underline"
      >
        {source.status === 'none' ? '設定金鑰' : '設定'}
      </Link>
    </p>
  )
}
