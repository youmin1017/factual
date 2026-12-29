// What the grids need to know of the mouse, whichever grid it is over:
// where it was pressed, whether it or the keys are in use, and which text
// under it is cut off. One set of listeners for the app (`trackPointer`).

/** Where the mouse was last pressed in a grid, until the next key. */
let press: { x: number; y: number } | null = null

/**
 * Where the press that opened an editor was, for its caret; null when a key
 * opened it, or a press outside the grids (a button, a menu).
 */
export function pressPoint(): { x: number; y: number } | null {
  return press
}

/**
 * Follows the mouse and the keys. A key marks the page `data-keys` until
 * the mouse moves again, so a mouse left lying on a grid does not light up
 * a line beside the cursor's (styles.css).
 */
export function trackPointer(): () => void {
  const root = document.documentElement
  const down = (e: PointerEvent) => {
    const grid =
      e.target instanceof Element && e.target.closest('[data-editor]')
    press = grid && e.button === 0 ? { x: e.clientX, y: e.clientY } : null
  }
  const key = () => {
    press = null
    root.dataset.keys = ''
  }
  const move = (e: PointerEvent) => {
    // Scrolling under a still mouse is reported as a move of nothing.
    if (e.movementX !== 0 || e.movementY !== 0) delete root.dataset.keys
  }
  const over = (e: PointerEvent) => {
    if (e.target instanceof Element) titleCutOff(e.target)
  }
  document.addEventListener('pointerdown', down, true)
  document.addEventListener('keydown', key, true)
  document.addEventListener('pointermove', move, true)
  document.addEventListener('pointerover', over, true)
  return () => {
    document.removeEventListener('pointerdown', down, true)
    document.removeEventListener('keydown', key, true)
    document.removeEventListener('pointermove', move, true)
    document.removeEventListener('pointerover', over, true)
  }
}

/**
 * Text cut off says the whole of itself under the mouse, unless it or what
 * it is in has a title already; no longer once it fits.
 */
function titleCutOff(target: Element) {
  const el = target.closest<HTMLElement>('.truncate')
  if (!el) return
  const ours = el.dataset.cutOff !== undefined
  if (el.scrollWidth > el.clientWidth) {
    if (!ours && el.closest('[title]')) return
    el.title = el.textContent
    el.dataset.cutOff = ''
  } else if (ours) {
    el.removeAttribute('title')
    delete el.dataset.cutOff
  }
}
