/**
 * How wide `text` is drawn in the page's sans font at `size` pixels, from a
 * canvas (no layout), remembered per text and size until web fonts load.
 */
export function textWidth(text: string, size: number): number {
  const key = `${size}|${text}`
  const known = widths.get(key)
  if (known !== undefined) return known
  if (!ready) {
    ready = true
    context = document.createElement('canvas').getContext('2d')
    family = getComputedStyle(document.body).fontFamily
    // Widths measured with a fallback font are measured again.
    document.fonts.addEventListener('loadingdone', () => widths.clear())
  }
  if (!context) return text.length * size
  context.font = `${size}px ${family}`
  const width = context.measureText(text).width
  if (widths.size > 5000) widths.clear()
  widths.set(key, width)
  return width
}

let ready = false
let context: CanvasRenderingContext2D | null = null
let family = ''
const widths = new Map<string, number>()
