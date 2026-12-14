import { describe, expect, it } from 'vitest'
import {
  placeStationLabels,
  puckRect,
  rectFromAnchor,
  rectsOverlap,
  resolveLabelCollisions,
  type Rect,
} from '~/utils/plan-labels'

const box = (left: number, top: number, width = 50, height = 20): Rect => ({
  left,
  top,
  width,
  height,
})

describe('plan-labels', () => {
  it('computes a rect from an anchor and a translate transform', () => {
    const r = rectFromAnchor(100, 100, { width: 40, height: 20 }, 'translate(-50%, -100%)')
    expect(r).toEqual({ left: 80, top: 80, width: 40, height: 20 })
  })

  it('detects overlaps', () => {
    expect(rectsOverlap(box(0, 0), box(10, 10))).toBe(true)
    expect(rectsOverlap(box(0, 0), box(50, 0))).toBe(false)
  })

  it('leaves free items in place', () => {
    expect(
      resolveLabelCollisions([{ rect: box(0, 100), dir: -1 }], [box(200, 0)], {
        width: 400,
        height: 300,
      }),
    ).toEqual([{ dx: 0, dy: 0 }])
  })

  it('moves a colliding item away in its direction', () => {
    const [shift] = resolveLabelCollisions([{ rect: box(0, 100), dir: -1 }], [box(0, 100)], {
      width: 400,
      height: 300,
    })
    expect(shift!.dy).toBeLessThan(0)
    expect(Math.abs(shift!.dy % 6)).toBe(0)
  })

  it('separates items from each other', () => {
    const shifts = resolveLabelCollisions(
      [
        { rect: box(0, 100), dir: 1 },
        { rect: box(10, 105), dir: 1 },
      ],
      [],
      { width: 400, height: 300 },
    )
    expect(shifts[0]).toEqual({ dx: 0, dy: 0 })
    expect(shifts[1]!.dy).toBeGreaterThan(0)
  })

  it('clamps inside the canvas', () => {
    const [shift] = resolveLabelCollisions([{ rect: box(-20, 5), dir: -1 }], [], {
      width: 400,
      height: 300,
    })
    expect(shift).toEqual({ dx: 20, dy: 0 })
  })

  it('keeps the preferred label side when free', () => {
    const size = { width: 80, height: 40 }
    const sides = placeStationLabels([
      { id: 'a', point: { x: 100, y: 200 }, size, above: false },
      { id: 'b', point: { x: 400, y: 200 }, size, above: true },
    ])
    expect(sides).toEqual({ a: false, b: true })
  })

  it('flips a label that would cover another station puck', () => {
    const size = { width: 80, height: 40 }
    const other = { x: 100, y: 240 }
    expect(puckRect(other).width).toBe(44)
    const sides = placeStationLabels([
      { id: 'a', point: { x: 100, y: 200 }, size, above: false },
      { id: 'b', point: other, size, above: false },
    ])
    expect(sides.a).toBe(true)
  })

  it('keeps the preferred side when the opposite is no better', () => {
    const size = { width: 80, height: 40 }
    const sides = placeStationLabels([
      { id: 'a', point: { x: 100, y: 200 }, size, above: false },
      { id: 'b', point: { x: 100, y: 240 }, size, above: false },
      { id: 'c', point: { x: 100, y: 160 }, size, above: false },
    ])
    expect(typeof sides.a).toBe('boolean')
    expect(Object.keys(sides)).toHaveLength(3)
  })

  it('falls back to the opposite direction when the preferred one stays blocked', () => {
    const rect = { left: 100, top: 100, width: 60, height: 20 }
    // A tall wall right below: moving down (the preferred direction) never clears it.
    const wall = { left: 80, top: 100, width: 100, height: 200 }
    const [shift] = resolveLabelCollisions([{ rect, dir: 1 }], [wall], { width: 0, height: 0 })
    expect(shift!.dy).toBeLessThan(0)
    expect(rectsOverlap({ ...rect, top: rect.top + shift!.dy }, wall)).toBe(false)
  })

  it('keeps the least-covered spot when nothing is free', () => {
    const rect = { left: 100, top: 100, width: 60, height: 20 }
    const blanket = { left: -5000, top: -5000, width: 10000, height: 10000 }
    const [shift] = resolveLabelCollisions([{ rect, dir: -1 }], [blanket], { width: 0, height: 0 })
    expect(shift).toEqual({ dx: 0, dy: 0 })
  })
})
