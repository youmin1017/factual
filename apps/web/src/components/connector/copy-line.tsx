import { CheckIcon, CopyIcon } from 'lucide-react'
import { useState } from 'react'
import { cn } from '#/lib/utils'

/** A line of text to copy, with its button. */
export function CopyLine({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <span className="flex min-w-0 items-center gap-2">
      <code
        className={cn(
          'min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs',
          text.includes('\n') && 'whitespace-pre',
        )}
      >
        {text}
      </code>
      <button
        type="button"
        aria-label="複製"
        className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(() => setDone(true))
        }
      >
        {done ? (
          <CheckIcon className="size-3.5 text-positive" />
        ) : (
          <CopyIcon className="size-3.5" />
        )}
        複製
      </button>
    </span>
  )
}
