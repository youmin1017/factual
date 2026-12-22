import { Fragment } from 'react'
import { splitHints } from '#/lib/hints'

/**
 * The line under a grid, `hjkl 移動 · i 編輯`: each key in ink and what it
 * does in grey, so a key is found at a glance. Text that is not about keys
 * stays as it is.
 */
export function Hints({ text }: { text: string }) {
  return (
    <span className="truncate text-muted-foreground" title={text}>
      {splitHints(text).map((h, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="text-muted-foreground/50"> · </span>}
          {h.key && <kbd className="text-foreground">{h.key}</kbd>}
          {h.key && h.text && ' '}
          {h.text}
        </Fragment>
      ))}
    </span>
  )
}
