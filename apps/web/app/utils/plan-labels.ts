/** A rectangle in canvas pixels (top-left origin). */
export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface LabelItem {
  rect: Rect
  /** Vertical direction to move in when colliding: -1 up, 1 down. */
  dir: -1 | 1
}

export interface LabelShift {
  dx: number
  dy: number
}

const TAG_HEIGHT = 22

/** Estimated size of an incident tag from its text. */
export const estimateTagSize = (text: string) => ({
  width: text.length * 7 + 18,
  height: TAG_HEIGHT,
})

/** Estimated size of a station label from its name and status line. */
export const estimateStationSize = (name: string, line: string) => ({
  width: Math.max(name.length * 8, line.length * 6.6) + 24,
  height: 40,
})

/** Rect of a box of size w x h placed at an anchor with a CSS `translate(a%, b%)` transform. */
export function rectFromAnchor(
  x: number,
  y: number,
  size: { width: number; height: number },
  transform: string,
): Rect {
  const match = /translate\(\s*(-?\d+(?:\.\d+)?)%(?:\s*,\s*(-?\d+(?:\.\d+)?)%)?\s*\)/.exec(
    transform,
  )
  const fx = match ? Number(match[1]) / 100 : 0
  const fy = match?.[2] ? Number(match[2]) / 100 : 0
  return {
    left: x + fx * size.width,
    top: y + fy * size.height,
    width: size.width,
    height: size.height,
  }
}

export const rectsOverlap = (a: Rect, b: Rect) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height

const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top))

/**
 * Places each item at the nearest collision-free spot: candidates are tried by increasing
 * distance, vertically in its preferred direction first, then the opposite one, then with
 * horizontal shifts. Items are clamped inside the canvas (a zero-sized canvas disables clamping).
 * When no candidate is free, the one covering the least area wins. Returns one shift per item.
 */
export function resolveLabelCollisions(
  items: LabelItem[],
  obstacles: Rect[],
  bounds: { width: number; height: number },
  step = 6,
  maxSteps = 10,
): LabelShift[] {
  const placed: Rect[] = []
  const clamp = (r: Rect): Rect => {
    if (!bounds.width || !bounds.height) return r
    return {
      ...r,
      left: Math.min(Math.max(r.left, 0), Math.max(0, bounds.width - r.width)),
      top: Math.min(Math.max(r.top, 0), Math.max(0, bounds.height - r.height)),
    }
  }
  return items.map((item) => {
    const others = [...obstacles, ...placed]
    const cost = (r: Rect) => others.reduce((sum, o) => sum + overlapArea(r, o), 0)
    const candidates: Rect[] = [clamp(item.rect)]
    for (let i = 1; i <= maxSteps; i++) {
      for (const dy of [item.dir * step * i, -item.dir * step * i]) {
        candidates.push(clamp({ ...item.rect, top: item.rect.top + dy }))
      }
      for (const dx of [-step * i * 2, step * i * 2]) {
        candidates.push(clamp({ ...item.rect, left: item.rect.left + dx }))
      }
    }
    let best = candidates[0]!
    let bestCost = cost(best)
    for (const c of candidates) {
      if (bestCost === 0) break
      const k = cost(c)
      if (k < bestCost) {
        best = c
        bestCost = k
      }
    }
    placed.push(best)
    return { dx: best.left - item.rect.left, dy: best.top - item.rect.top }
  })
}

/** Offset between a station point and its label anchor. */
export const LABEL_OFFSET = 26

/** Obstacle rect of a projected station puck (slightly taller upward: pucks are 3D). */
export const puckRect = (p: { x: number; y: number }): Rect => ({
  left: p.x - 22,
  top: p.y - 24,
  width: 44,
  height: 36,
})

/** Rect of a station label on the chosen side of its point. */
export const labelRect = (
  p: { x: number; y: number },
  size: { width: number; height: number },
  above: boolean,
): Rect =>
  rectFromAnchor(
    p.x,
    p.y + (above ? -LABEL_OFFSET : LABEL_OFFSET),
    size,
    above ? 'translate(-50%, -100%)' : 'translate(-50%, 0)',
  )

export interface StationLabelInput {
  id: string
  point: { x: number; y: number }
  size: { width: number; height: number }
  /** Preferred side: true = above the point. */
  above: boolean
}

/**
 * Picks the side of each station label: the preferred one, or the opposite when the preferred
 * box hits another station's puck or an already placed label (the side with fewer hits wins).
 */
export function placeStationLabels(stations: StationLabelInput[]): Record<string, boolean> {
  const pucks = stations.map((s) => ({ id: s.id, rect: puckRect(s.point) }))
  const placed: Rect[] = []
  const sides: Record<string, boolean> = {}
  for (const s of stations) {
    const hits = (above: boolean) => {
      const r = labelRect(s.point, s.size, above)
      return (
        pucks.filter((p) => p.id !== s.id && rectsOverlap(r, p.rect)).length +
        placed.filter((o) => rectsOverlap(r, o)).length
      )
    }
    const preferred = hits(s.above)
    const above = preferred > 0 && hits(!s.above) < preferred ? !s.above : s.above
    sides[s.id] = above
    placed.push(labelRect(s.point, s.size, above))
  }
  return sides
}
