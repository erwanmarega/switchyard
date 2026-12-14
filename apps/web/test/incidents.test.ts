import { describe, it, expect } from 'vitest'
import type { ProjectPath } from '@switchyard/plugin-sdk'
import type { ApiConnection, ApiIncident, ApiIntegration } from '~/utils/api-types'
import { pickIncident, toProjectIncident } from '~/utils/incidents'

const path: ProjectPath = {
  nodes: [
    { id: 'n-web', integrationId: 'vercel', label: 'Web', connectionId: 'c-vercel' },
    { id: 'n-db', integrationId: 'supabase', label: 'DB', connectionId: 'c-supa' },
    { id: 'n-pay', integrationId: 'stripe', label: 'Pay', connectionId: null },
  ],
  edges: [
    { id: 'e1', from: 'n-web', to: 'n-db' },
    { id: 'e2', from: 'n-pay', to: 'n-web' },
    { id: 'e3', from: 'n-db', to: 'n-pay' },
  ],
}

const connection = (id: string, integrationId: string, label: string): ApiConnection => ({
  id,
  projectId: 'p',
  integrationId,
  label,
  config: {},
  secretFields: [],
  createdAt: '',
  updatedAt: '',
})
const connections = [
  connection('c-vercel', 'vercel', 'Prod'),
  connection('c-supa', 'supabase', 'Base'),
  connection('c-free', 'stripe', 'Libre'),
]
const integrations: ApiIntegration[] = [
  { id: 'vercel', name: 'Vercel', checks: [], credentialsSchema: [] },
  { id: 'supabase', name: 'Supabase', checks: [], credentialsSchema: [] },
  { id: 'stripe', name: 'Stripe', checks: [], credentialsSchema: [] },
]

const incident = (over: Partial<ApiIncident> = {}): ApiIncident => ({
  id: 'i',
  connectionId: 'c-vercel',
  severity: 'error',
  summary: 'Le site ne répond plus',
  openedAt: '2026-12-14T13:02:00.000Z',
  resolvedAt: null,
  ...over,
})

describe('pickIncident', () => {
  it('returns null for an empty list', () => {
    expect(pickIncident([])).toBeNull()
  })

  it('prefers an error over a warning, whatever the age', () => {
    const warning = incident({ id: 'w', severity: 'warning', openedAt: '2026-12-01T00:00:00Z' })
    const error = incident({ id: 'e', severity: 'error', openedAt: '2026-12-14T00:00:00Z' })
    expect(pickIncident([warning, error])?.id).toBe('e')
  })

  it('then picks the oldest', () => {
    const a = incident({ id: 'a', openedAt: '2026-12-14T10:00:00Z' })
    const b = incident({ id: 'b', openedAt: '2026-12-14T08:00:00Z' })
    const c = incident({ id: 'c', openedAt: '2026-12-14T09:00:00Z' })
    expect(pickIncident([a, b, c])?.id).toBe('b')
  })
})

describe('toProjectIncident', () => {
  it('is null without open incident', () => {
    expect(toProjectIncident([], path, connections, integrations)).toBeNull()
  })

  it('breaks the edges around the node for an error', () => {
    const result = toProjectIncident([incident()], path, connections, integrations)!
    expect(result.causeNodeId).toBe('n-web')
    expect(result.symptomNodeId).toBe('n-web')
    expect(result.brokenEdgeIds).toEqual(['e1', 'e2'])
    expect(result.since).toBe('2026-12-14T13:02:00.000Z')
  })

  it('breaks nothing for a warning', () => {
    const result = toProjectIncident(
      [incident({ severity: 'warning' })],
      path,
      connections,
      integrations,
    )!
    expect(result.brokenEdgeIds).toEqual([])
    expect(result.causeTag).toMatch(/^AVERTISSEMENT \d{2}H\d{2}$/)
  })

  it('formats the cause tag in Paris time', () => {
    // 13:02 UTC in December is 14:02 in Paris (UTC+1), whatever the machine's time zone.
    const result = toProjectIncident(
      [incident({ openedAt: '2026-12-14T13:02:00.000Z' })],
      path,
      connections,
      integrations,
    )!
    expect(result.causeTag).toBe('PANNE 14H02')
  })

  it('builds the message and highlights the connection label', () => {
    const result = toProjectIncident([incident()], path, connections, integrations)!
    expect(result.message).toBe('Prod (Vercel) : Le site ne répond plus')
    expect(result.highlight).toBe('Prod')
  })

  it('counts the other open incidents', () => {
    const open = [
      incident({ id: 'a' }),
      incident({ id: 'b', connectionId: 'c-supa' }),
      incident({ id: 'c', connectionId: 'c-supa', severity: 'warning' }),
    ]
    const result = toProjectIncident(open, path, connections, integrations)!
    expect(result.message).toBe(
      'Prod (Vercel) : Le site ne répond plus · 2 autre(s) incident(s) en cours',
    )
  })

  it('still produces a banner when the connection is not on the path', () => {
    const result = toProjectIncident(
      [incident({ connectionId: 'c-free' })],
      path,
      connections,
      integrations,
    )!
    expect(result.causeNodeId).toBe('')
    expect(result.symptomNodeId).toBe('')
    expect(result.brokenEdgeIds).toEqual([])
    expect(result.message).toBe('Libre (Stripe) : Le site ne répond plus')
  })

  it('copes with a connection that no longer exists', () => {
    const result = toProjectIncident(
      [incident({ connectionId: 'gone' })],
      path,
      connections,
      integrations,
    )!
    expect(result.message).toBe('Connexion supprimée : Le site ne répond plus')
  })
})
