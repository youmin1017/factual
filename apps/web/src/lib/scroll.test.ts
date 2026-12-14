import assert from 'node:assert/strict'
import {
  halfView,
  keepInView,
  pageView,
  revealTop,
  scrollStep,
} from './scroll.ts'

// Lines of 32px under a 32px head; the view is 352px (the head and 10
// lines); line i's top is 32 + 32i.
const H = 32
const view = (scrollTop: number) => ({
  scrollTop,
  clientHeight: 352,
  scrollHeight: H + 30 * H,
})
const top = (i: number) => H + i * H
const lines = Array.from({ length: 30 }, (_, i) => ({
  index: i,
  top: top(i),
  height: H,
}))

// A line in view leaves the view alone; one under the head or below the
// bottom scrolls just enough.
assert.equal(revealTop(view(0), top(5), H, H), 0)
assert.equal(revealTop(view(0), top(9), H, H), 0)
assert.equal(revealTop(view(0), top(10), H, H), 32)
assert.equal(revealTop(view(320), top(9), H, H), 288)
assert.equal(revealTop(view(320), top(0), H, H), 0)
// A settings line under its line, taller lines too.
assert.equal(revealTop(view(0), top(12), 64, H), top(12) + 64 - 352)
// Taller than the view: its top shows.
assert.equal(revealTop(view(0), top(3), 900, H), top(3) - H)

// <C-e> and <C-y>: whole lines from the nearest, no further than the ends.
assert.equal(scrollStep(view(0), 1, H), 32)
assert.equal(scrollStep(view(0), -1, H), 0)
assert.equal(scrollStep(view(40), 1, H), 64)
assert.equal(scrollStep(view(600), 5, H), H + 30 * H - 352)

// The cursor's line kept in view: to the first line shown when it went
// above, the last when below, nowhere when it shows.
assert.equal(keepInView(lines, 0, view(32), H), 1)
assert.equal(keepInView(lines, 5, view(32), H), null)
assert.equal(keepInView(lines, 11, view(32), H), 10)
// Not measured (virtualized): by its index.
assert.equal(keepInView(lines.slice(3, 20), 1, view(96), H), 3)
assert.equal(keepInView(lines.slice(3, 20), 25, view(96), H), 12)
assert.equal(keepInView([], 3, view(0), H), null)
// On a settings line under line 9 (its top 352, below a view at 0): it left
// the view though line 9 shows, so the cursor comes to the last line shown;
// one still showing stays.
assert.equal(keepInView(lines, 9, view(0), H, { top: 352, height: H }), 9)
assert.equal(keepInView(lines, 9, view(64), H, { top: 352, height: H }), null)
// Its line gone above but the settings line still shown: it stays.
assert.equal(keepInView(lines, 0, view(64), H, { top: 96, height: H }), null)

assert.equal(halfView(320, H), 5)
assert.equal(halfView(10, H), 1)
assert.equal(pageView(320, H), 10)

console.log('scroll: ok')
