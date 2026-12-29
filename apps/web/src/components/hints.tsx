import { Fragment } from 'react'
import { pressKeys, useEditorStatus } from '#/lib/editorStatus'
import { hintKeys, splitHints } from '#/lib/hints'

/**
 * The line under a grid, `hjkl 移動 · i 編輯`: each key in ink and what it
 * does in grey, so a key is found at a glance; in Vim mode a click on one
 * presses it (ADR-254). Text that is not about keys stays as it is.
 */
export function Hints({ text }: { text: string }) {
  return (
    <span className="truncate text-muted-foreground">
      {splitHints(text).map((h, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="text-muted-foreground/50"> · </span>}
          {h.key ? <KeyHint keys={h.key}>{h.text}</KeyHint> : h.text}
        </Fragment>
      ))}
    </span>
  )
}

/** A key and what it does, a button that presses it while Vim keys work. */
export function KeyHint({
  keys,
  children,
}: {
  /** As a hint names them: `o`, `dd`, `:w`. */
  keys: string
  children?: React.ReactNode
}) {
  const editor = useEditorStatus()
  const press = editor && !editor.standard ? hintKeys(keys) : null
  const shown = (
    <>
      <kbd className="font-mono text-foreground">{keys}</kbd>
      {children && ' '}
      {children}
    </>
  )
  if (!press) return shown
  return (
    <button
      type="button"
      tabIndex={-1}
      // The grid keeps the focus, and what is being typed.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => pressKeys(press)}
      className="cursor-pointer rounded-sm decoration-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
    >
      {shown}
    </button>
  )
}
