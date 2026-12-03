import { KeyboardIcon, PlusIcon, Redo2Icon, Undo2Icon } from 'lucide-react'
import { cn } from '#/lib/utils'

export interface BarAction {
  label: string
  run: () => void
  destructive?: boolean
}

/**
 * The bar over a grid in standard mode (ADR-155): adding a line, undo and
 * redo, what can be done to the ticked lines, and whether the changes were
 * saved by themselves.
 */
export function StandardBar({
  addLabel,
  onAdd,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  ticked,
  unit,
  actions,
  onUntick,
  savedAt,
  onHelp,
}: {
  /** The add button; left out where the user may not add lines. */
  addLabel?: string
  onAdd?: () => void
  onUndo: () => void
  onRedo: () => void
  canUndo: boolean
  canRedo: boolean
  /** How many lines are ticked, and what they are counted in (筆, 行). */
  ticked: number
  unit: string
  actions: Array<BarAction>
  onUntick: () => void
  savedAt: number | null
  /** Opens the page's key reference (`?` types into a cell here). */
  onHelp: () => void
}) {
  const button =
    'inline-flex h-7 items-center gap-1 rounded-md px-2 text-sm hover:bg-accent disabled:pointer-events-none disabled:opacity-40'
  // Buttons keep the grid's focus (and its cell editor) on mousedown.
  const keep = (e: React.MouseEvent) => e.preventDefault()
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-rule/60 text-sm">
      {onAdd && (
        <>
          <button
            type="button"
            className={button}
            onMouseDown={keep}
            onClick={onAdd}
          >
            <PlusIcon className="size-4" />
            {addLabel}
          </button>
          <span className="mx-1 h-4 w-px bg-rule" />
        </>
      )}
      <button
        type="button"
        className={button}
        onMouseDown={keep}
        onClick={onUndo}
        disabled={!canUndo}
        title="復原（Ctrl-Z）"
        aria-label="復原"
      >
        <Undo2Icon className="size-4" />
      </button>
      <button
        type="button"
        className={button}
        onMouseDown={keep}
        onClick={onRedo}
        disabled={!canRedo}
        title="重做（Ctrl-Y）"
        aria-label="重做"
      >
        <Redo2Icon className="size-4" />
      </button>
      {ticked > 0 && (
        <>
          <span className="mx-1 h-4 w-px bg-rule" />
          <span className="px-1 text-muted-foreground">
            已勾選 {ticked} {unit}
          </span>
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={cn(button, a.destructive && 'text-destructive')}
              onMouseDown={keep}
              onClick={a.run}
            >
              {a.label}
            </button>
          ))}
          <button
            type="button"
            className={button}
            onMouseDown={keep}
            onClick={onUntick}
          >
            取消勾選
          </button>
        </>
      )}
      <span className="ml-auto px-2 text-xs text-muted-foreground">
        {savedAt ? '變更已自動儲存' : ''}
      </span>
      <button
        type="button"
        className={button}
        onMouseDown={keep}
        onClick={onHelp}
        title="滑鼠和按鍵的用法"
      >
        <KeyboardIcon className="size-4" />
        快捷鍵
      </button>
    </div>
  )
}
