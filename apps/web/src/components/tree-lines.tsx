import { Fragment } from 'react'
import { cn } from '#/lib/utils'
import type { TreeGuide } from '#/lib/tree'

/**
 * The tree lines before a name (ADR-197), inside a cell positioned
 * `relative`: each stroke under the arrow of the line at its depth, the
 * first arrow's middle `origin` rem in and each level `step` rem further, a
 * branch reaching to just before this line's own arrow.
 */
export function TreeLines({
  guides,
  origin,
  step = 1.25,
}: {
  guides: Array<TreeGuide>
  origin: number
  step?: number
}) {
  return guides.map((g) => {
    const left = `${origin + (g.depth - 1) * step}rem`
    const branch = g.kind === 'tee' || g.kind === 'end'
    return (
      <Fragment key={`${g.kind}${g.depth}`}>
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute w-px bg-muted-foreground/40',
            g.kind === 'start' ? 'top-[calc(50%+0.5rem)]' : 'top-0',
            g.kind === 'end' ? 'bottom-1/2' : '-bottom-px',
          )}
          style={{ left }}
        />
        {branch && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-1/2 h-px w-[0.6875rem] bg-muted-foreground/40"
            style={{ left }}
          />
        )}
      </Fragment>
    )
  })
}
