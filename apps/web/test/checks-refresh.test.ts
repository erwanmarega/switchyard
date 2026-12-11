import { describe, it, expect } from 'vitest'
import { checksRefreshDelay } from '~/utils/checks-refresh'
import type { ApiCheckResult, ApiConnection } from '~/utils/api-types'

const conn = (id: string): ApiConnection => ({
  id,
  projectId: 'p1',
  integrationId: 'vercel',
  label: id,
  config: {},
  secretFields: [],
  createdAt: '',
  updatedAt: '',
})
const result = (connectionId: string): ApiCheckResult => ({
  connectionId,
  checkId: 'x',
  status: 'ok',
  message: '',
  checkedAt: '2026-01-01T00:00:00Z',
})

describe('checksRefreshDelay', () => {
  it('is fast while a connection has no result', () => {
    expect(checksRefreshDelay([conn('a'), conn('b')], [result('a')])).toBe(5_000)
  })
  it('is slow when every connection has results or there are none', () => {
    expect(checksRefreshDelay([conn('a')], [result('a')])).toBe(30_000)
    expect(checksRefreshDelay([], [])).toBe(30_000)
  })
})
