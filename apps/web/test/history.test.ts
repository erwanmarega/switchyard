import { describe, it, expect } from 'vitest'
import type { ApiHistorySegment } from '~/utils/api-types'
import { availability, formatAvailability, formatDuration, positionSegments } from '~/utils/history'

const seg = (status: ApiHistorySegment['status'], from: string, to: string): ApiHistorySegment => ({
  status,
  from,
  to,
  message: '',
})

const FROM = '2026-12-14T00:00:00Z'
const TO = '2026-12-14T10:00:00Z'

describe('positionSegments', () => {
  it('places segments proportionally and leaves gaps', () => {
    const out = positionSegments(
      [
        seg('ok', '2026-12-14T01:00:00Z', '2026-12-14T03:00:00Z'),
        seg('error', '2026-12-14T05:00:00Z', '2026-12-14T10:00:00Z'),
      ],
      FROM,
      TO,
    )
    expect(out.map((p) => [p.left, p.width])).toEqual([
      [10, 20],
      [50, 50],
    ])
  })

  it('clips to the window and drops empty ones', () => {
    const out = positionSegments(
      [
        seg('ok', '2026-12-13T20:00:00Z', '2026-12-14T02:00:00Z'),
        seg('ok', '2026-12-15T00:00:00Z', '2026-12-15T01:00:00Z'),
      ],
      FROM,
      TO,
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ left: 0, width: 20 })
  })
})

describe('availability', () => {
  it('ignores gaps', () => {
    const v = availability(
      [
        seg('ok', '2026-12-14T02:00:00Z', '2026-12-14T04:00:00Z'),
        seg('error', '2026-12-14T04:00:00Z', '2026-12-14T05:00:00Z'),
      ],
      FROM,
      TO,
    )
    expect(v).toBeCloseTo(66.667, 2)
  })

  it('ignores unknown segments', () => {
    const v = availability(
      [seg('ok', FROM, '2026-12-14T03:00:00Z'), seg('unknown', '2026-12-14T03:00:00Z', TO)],
      FROM,
      TO,
    )
    expect(v).toBe(100)
  })

  it('is null without data', () => {
    expect(availability([], FROM, TO)).toBeNull()
    expect(availability([seg('unknown', FROM, TO)], FROM, TO)).toBeNull()
  })
})

describe('formatAvailability', () => {
  it('uses French decimals and truncates', () => {
    expect(formatAvailability(99.3)).toBe('99,3 %')
    expect(formatAvailability(99.96)).toBe('99,9 %')
    expect(formatAvailability(100)).toBe('100,0 %')
    expect(formatAvailability(null)).toBe('—')
  })
})

describe('formatDuration', () => {
  it('formats minutes, hours and days', () => {
    expect(formatDuration(10_000)).toBe("moins d'1 min")
    expect(formatDuration(12 * 60_000)).toBe('12 min')
    expect(formatDuration(135 * 60_000)).toBe('2 h 15 min')
    expect(formatDuration(120 * 60_000)).toBe('2 h')
    expect(formatDuration(27 * 3_600_000)).toBe('1 j 3 h')
  })
})
