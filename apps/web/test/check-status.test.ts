import { describe, it, expect, vi, afterEach } from 'vitest'
import { buildNodeView, toOverview, toProjectPath, worstStatus } from '~/utils/check-status'
import type {
  ApiCheckResult,
  ApiConnection,
  ApiIntegration,
  ApiPath,
  ApiProject,
} from '~/utils/api-types'

const integrations: ApiIntegration[] = [
  {
    id: 'vercel',
    name: 'Vercel',
    checks: [
      { id: 'deploy', title: 'Dernier déploiement' },
      { id: 'domain', title: 'Domaine' },
    ],
    credentialsSchema: [],
  },
]

const connection: ApiConnection = {
  id: 'c1',
  projectId: 'p1',
  integrationId: 'vercel',
  label: 'prod',
  config: {},
  secretFields: ['token'],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

const result = (checkId: string, status: ApiCheckResult['status'], at: string): ApiCheckResult => ({
  connectionId: 'c1',
  checkId,
  status,
  message: `${checkId} ${status}`,
  checkedAt: at,
})

const path = (connectionId: string | null): ApiPath => ({
  nodes: [{ id: 'n1', integrationId: 'vercel', label: 'Front', connectionId }],
  edges: [],
})

describe('worstStatus', () => {
  it('orders error > warning > unknown > ok', () => {
    expect(worstStatus(['ok', 'unknown'])).toBe('unknown')
    expect(worstStatus(['ok', 'warning', 'unknown'])).toBe('warning')
    expect(worstStatus(['warning', 'error', 'ok'])).toBe('error')
    expect(worstStatus(['ok', 'ok'])).toBe('ok')
  })
  it('is unknown when empty', () => {
    expect(worstStatus([])).toBe('unknown')
  })
})

describe('buildNodeView', () => {
  it('marks a node without connection as not monitored', () => {
    const view = buildNodeView({ path: path(null), checks: [], integrations, connections: [] })
    expect(view.statuses.n1).toBe('unknown')
    expect(view.diagnostics.n1!.summary).toBe(
      'Gare non surveillée : associe une connexion pour la vérifier.',
    )
    expect(view.diagnostics.n1!.checks).toEqual([])
  })

  it('treats a missing connection as not monitored', () => {
    const view = buildNodeView({ path: path('gone'), checks: [], integrations, connections: [] })
    expect(view.statuses.n1).toBe('unknown')
    expect(view.diagnostics.n1!.summary).toContain('non surveillée')
    expect(view.diagnostics.n1!.checkedAt).toBe('')
  })

  it('waits for the first check when there is no result yet', () => {
    const view = buildNodeView({
      path: path('c1'),
      checks: [],
      integrations,
      connections: [connection],
    })
    expect(view.statuses.n1).toBe('unknown')
    expect(view.diagnostics.n1!.summary).toBe('Première vérification en attente.')
    expect(view.diagnostics.n1!.checkedAt).toBe('')
    expect(view.diagnostics.n1!.checks).toEqual([])
  })

  it('builds the diagnostic from the results, in declared order', () => {
    const view = buildNodeView({
      path: path('c1'),
      checks: [
        result('domain', 'warning', '2026-11-23T10:00:00Z'),
        result('deploy', 'ok', '2026-11-23T10:05:00Z'),
        result('extra', 'ok', '2026-11-23T09:00:00Z'),
      ],
      integrations,
      connections: [connection],
    })
    const d = view.diagnostics.n1!
    expect(view.statuses.n1).toBe('warning')
    expect(d.checks.map((c) => c.id)).toEqual(['deploy', 'domain', 'extra'])
    expect(d.checks[0]).toEqual({
      id: 'deploy',
      label: 'Dernier déploiement',
      status: 'ok',
      detail: 'deploy ok',
    })
    expect(d.checks[2]!.label).toBe('extra')
    expect(d.checkedAt).toBe('2026-11-23T10:05:00Z')
    expect(d.summary).toBe('1 vérification(s) en avertissement.')
    expect(d.statusLine).toBe('Avertissement · prod')
    expect(d.description).toBe('Vercel · prod')
  })

  it.each([
    ['ok', 'Toutes les vérifications sont au vert.', 'OK · prod'],
    ['error', '2 vérification(s) en erreur.', 'Erreur · prod'],
    ['unknown', 'État inconnu : la dernière vérification n’a pas abouti.', 'Inconnu · prod'],
  ] as const)('summarises %s', (status, summary, line) => {
    const checks =
      status === 'error'
        ? [
            result('deploy', 'error', '2026-11-23T10:00:00Z'),
            result('domain', 'error', '2026-11-23T10:00:00Z'),
          ]
        : [result('deploy', status, '2026-11-23T10:00:00Z')]
    const view = buildNodeView({
      path: path('c1'),
      checks,
      integrations,
      connections: [connection],
    })
    expect(view.diagnostics.n1!.summary).toBe(summary)
    expect(view.diagnostics.n1!.statusLine).toBe(line)
  })

  it('ignores results of other connections', () => {
    const other = { ...result('deploy', 'error', '2026-11-23T10:00:00Z'), connectionId: 'c2' }
    const view = buildNodeView({
      path: path('c1'),
      checks: [other],
      integrations,
      connections: [connection],
    })
    expect(view.diagnostics.n1!.summary).toBe('Première vérification en attente.')
  })
})

describe('toProjectPath', () => {
  it('keeps nodes, connection ids and edge labels', () => {
    const out = toProjectPath({
      nodes: [{ id: 'n1', integrationId: 'vercel', label: 'Front', connectionId: 'c1' }],
      edges: [
        { id: 'e1', from: 'n1', to: 'n2', label: 'HTTP' },
        { id: 'e2', from: 'n2', to: 'n1' },
      ],
    })
    expect(out.nodes[0]).toEqual({
      id: 'n1',
      integrationId: 'vercel',
      label: 'Front',
      connectionId: 'c1',
    })
    expect(out.edges[0]).toEqual({ id: 'e1', from: 'n1', to: 'n2', label: 'HTTP' })
    expect(out.edges[1]).toEqual({ id: 'e2', from: 'n2', to: 'n1' })
  })
})

describe('toOverview', () => {
  const project: ApiProject = {
    id: 'p1',
    name: 'Boutique',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
  afterEach(() => vi.useRealTimers())

  it('uses the given nextCheckAt', () => {
    expect(toOverview(project, null, 0, '2026-11-23T13:36:00Z')).toEqual({
      name: 'Boutique',
      incident: null,
      openIncidents: 0,
      deadlines: [],
      nextCheckAt: '2026-11-23T13:36:00Z',
    })
  })

  it('carries the incident and its count', () => {
    const incident = {
      message: 'm',
      since: 's',
      causeNodeId: 'a',
      symptomNodeId: 'a',
      brokenEdgeIds: [],
      causeTag: 't',
    }
    const overview = toOverview(project, incident, 3)
    expect(overview.incident).toBe(incident)
    expect(overview.openIncidents).toBe(3)
  })

  it('defaults to five minutes from now', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-23T13:00:00Z'))
    expect(toOverview(project).nextCheckAt).toBe('2026-11-23T13:05:00.000Z')
  })
})
