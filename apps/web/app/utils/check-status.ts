import type { CheckStatus, ProjectPath } from '@switchyard/plugin-sdk'
import type {
  ApiCheckResult,
  ApiConnection,
  ApiIntegration,
  ApiPath,
  ApiProject,
} from '~/utils/api-types'
import type {
  DiagnosticCheck,
  NodeDiagnostic,
  ProjectIncident,
  ProjectOverviewData,
} from '~/utils/diagnostics'

const SEVERITY: Record<CheckStatus, number> = { ok: 0, unknown: 1, warning: 2, error: 3 }

const STATUS_LABEL: Record<CheckStatus, string> = {
  ok: 'OK',
  warning: 'Avertissement',
  error: 'Erreur',
  unknown: 'Inconnu',
}

/** Worst status (error > warning > unknown > ok); an empty list is unknown. */
export function worstStatus(statuses: CheckStatus[]): CheckStatus {
  if (statuses.length === 0) return 'unknown'
  return statuses.reduce((worst, s) => (SEVERITY[s] > SEVERITY[worst] ? s : worst))
}

export interface NodeViewInput {
  path: ApiPath
  checks: ApiCheckResult[]
  integrations: ApiIntegration[]
  connections: ApiConnection[]
}

export interface NodeView {
  statuses: Record<string, CheckStatus>
  diagnostics: Record<string, NodeDiagnostic>
}

function summaryFor(status: CheckStatus, results: ApiCheckResult[]): string {
  const count = results.filter((r) => r.status === status).length
  if (status === 'ok') return 'Toutes les vérifications sont au vert.'
  if (status === 'warning') return `${count} vérification(s) en avertissement.`
  if (status === 'error') return `${count} vérification(s) en erreur.`
  return 'État inconnu : la dernière vérification n’a pas abouti.'
}

function latest(results: ApiCheckResult[]): string {
  return results.reduce(
    (max, r) => (Date.parse(r.checkedAt) > Date.parse(max) ? r.checkedAt : max),
    results[0]!.checkedAt,
  )
}

export function buildNodeView({
  path,
  checks,
  integrations,
  connections,
}: NodeViewInput): NodeView {
  const statuses: Record<string, CheckStatus> = {}
  const diagnostics: Record<string, NodeDiagnostic> = {}
  const connectionsById = new Map(connections.map((c) => [c.id, c]))
  const integrationsById = new Map(integrations.map((i) => [i.id, i]))
  // No result yet: an empty checkedAt is skipped by lastCheckedAt and hidden by the panel, so the
  // page never claims a verification that did not happen.
  const never = ''

  for (const node of path.nodes) {
    const connection = node.connectionId ? connectionsById.get(node.connectionId) : undefined
    if (!connection) {
      statuses[node.id] = 'unknown'
      diagnostics[node.id] = {
        summary: 'Gare non surveillée : associe une connexion pour la vérifier.',
        checkedAt: never,
        checks: [],
      }
      continue
    }

    const integration = integrationsById.get(connection.integrationId)
    const results = checks.filter((c) => c.connectionId === connection.id)
    const description = `${integration?.name ?? connection.integrationId} · ${connection.label}`

    if (results.length === 0) {
      statuses[node.id] = 'unknown'
      diagnostics[node.id] = {
        summary: 'Première vérification en attente.',
        checkedAt: never,
        checks: [],
        description,
      }
      continue
    }

    const declared = integration?.checks ?? []
    const order = (id: string) => {
      const i = declared.findIndex((c) => c.id === id)
      return i === -1 ? declared.length : i
    }
    const sorted = [...results].sort((a, b) => order(a.checkId) - order(b.checkId))
    const diagnosticChecks: DiagnosticCheck[] = sorted.map((r) => ({
      id: r.checkId,
      label: declared.find((c) => c.id === r.checkId)?.title ?? r.checkId,
      status: r.status,
      detail: r.message,
    }))
    const status = worstStatus(results.map((r) => r.status))
    statuses[node.id] = status
    diagnostics[node.id] = {
      summary: summaryFor(status, results),
      checkedAt: latest(results),
      checks: diagnosticChecks,
      statusLine: `${STATUS_LABEL[status]} · ${connection.label}`,
      description,
    }
  }

  return { statuses, diagnostics }
}

export function toProjectPath(path: ApiPath): ProjectPath {
  return {
    nodes: path.nodes.map((n) => ({
      id: n.id,
      integrationId: n.integrationId,
      label: n.label,
      connectionId: n.connectionId,
    })),
    edges: path.edges.map((e) => ({
      id: e.id,
      from: e.from,
      to: e.to,
      ...(e.label !== undefined ? { label: e.label } : {}),
    })),
  }
}

const NEXT_CHECK_DELAY_MS = 5 * 60 * 1000

/** `nextCheckAt` defaults to five minutes from now (the scheduler's rough cadence). */
export function toOverview(
  project: ApiProject,
  incident: ProjectIncident | null = null,
  openIncidents = 0,
  nextCheckAt?: string,
): ProjectOverviewData {
  return {
    name: project.name,
    incident,
    openIncidents,
    deadlines: [],
    nextCheckAt: nextCheckAt ?? new Date(Date.now() + NEXT_CHECK_DELAY_MS).toISOString(),
  }
}
