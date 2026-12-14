import type { ApiHistorySegment } from '~/utils/api-types'

export interface PositionedSegment {
  segment: ApiHistorySegment
  /** Percentages of the bar width. */
  left: number
  width: number
}

/** Segments placed proportionally in [from, to]; anything outside the window is clipped. */
export function positionSegments(
  segments: ApiHistorySegment[],
  from: string,
  to: string,
): PositionedSegment[] {
  const start = Date.parse(from)
  const total = Date.parse(to) - start
  if (!(total > 0)) return []
  const out: PositionedSegment[] = []
  for (const segment of segments) {
    const a = Math.max(Date.parse(segment.from), start)
    const b = Math.min(Date.parse(segment.to), start + total)
    if (!(b > a)) continue
    out.push({ segment, left: ((a - start) / total) * 100, width: ((b - a) / total) * 100 })
  }
  return out
}

/**
 * Share of ok time over the time covered by a known result, in percent (null when none).
 * Gaps ("no data") and unknown segments say nothing about the service, so neither counts.
 */
export function availability(
  segments: ApiHistorySegment[],
  from: string,
  to: string,
): number | null {
  const start = Date.parse(from)
  const end = Date.parse(to)
  let ok = 0
  let known = 0
  for (const s of segments) {
    if (s.status === 'unknown') continue
    const length = Math.min(Date.parse(s.to), end) - Math.max(Date.parse(s.from), start)
    if (!(length > 0)) continue
    known += length
    if (s.status === 'ok') ok += length
  }
  return known > 0 ? (ok / known) * 100 : null
}

/** "99,3 %", truncated (never rounded up to "100,0 %" when something failed); "—" without data. */
export function formatAvailability(value: number | null): string {
  if (value === null) return '—'
  const truncated = Math.floor(value * 10 + 1e-9) / 10
  return `${truncated.toFixed(1).replace('.', ',')}\u00a0%`
}

/** "12 min", "2 h 15 min", "2 h", "1 j 3 h"; under a minute: "moins d'1 min". */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes < 1) return "moins d'1 min"
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`
  const days = Math.floor(hours / 24)
  return hours % 24 ? `${days} j ${hours % 24} h` : `${days} j`
}
