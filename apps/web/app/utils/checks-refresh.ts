import type { ApiCheckResult, ApiConnection } from '~/utils/api-types'

export const CHECKS_REFRESH_MS = 30_000
export const CHECKS_WAITING_REFRESH_MS = 5_000

/** Refresh quickly while a connection has no check result yet, slowly otherwise. */
export function checksRefreshDelay(connections: ApiConnection[], checks: ApiCheckResult[]): number {
  const withResults = new Set(checks.map((c) => c.connectionId))
  return connections.some((c) => !withResults.has(c.id))
    ? CHECKS_WAITING_REFRESH_MS
    : CHECKS_REFRESH_MS
}
