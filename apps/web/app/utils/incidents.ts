import type { ProjectPath } from '@switchyard/plugin-sdk'
import type { ApiConnection, ApiIncident, ApiIntegration } from '~/utils/api-types'
import type { ProjectIncident } from '~/utils/diagnostics'

/** Most severe first (error > warning), then the oldest. */
export function pickIncident(open: ApiIncident[]): ApiIncident | null {
  let best: ApiIncident | null = null
  for (const incident of open) {
    if (!best) {
      best = incident
      continue
    }
    const a = incident.severity === 'error' ? 1 : 0
    const b = best.severity === 'error' ? 1 : 0
    if (a > b || (a === b && Date.parse(incident.openedAt) < Date.parse(best.openedAt))) {
      best = incident
    }
  }
  return best
}

const timeFormat = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** Paris time as "14H02" (same zone as the rest of the dashboard), the format of the plan tags. */
function tagClock(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const part = (type: string) => timeFormat.formatToParts(date).find((p) => p.type === type)!.value
  return `${part('hour')}H${part('minute')}`
}

/** Banner and plan data for the open incidents of a project; null when none is open. */
export function toProjectIncident(
  open: ApiIncident[],
  path: ProjectPath,
  connections: ApiConnection[],
  integrations: ApiIntegration[],
): ProjectIncident | null {
  const incident = pickIncident(open)
  if (!incident) return null

  const connection = connections.find((c) => c.id === incident.connectionId)
  const integration = integrations.find((i) => i.id === connection?.integrationId)
  const label = connection?.label ?? 'Connexion supprimée'
  const where = integration ? `${label} (${integration.name})` : label

  // An unbound connection still gets a banner; '' matches no station, which the plan tolerates.
  const nodeId = path.nodes.find((n) => n.connectionId === incident.connectionId)?.id ?? ''
  const brokenEdgeIds =
    incident.severity === 'error' && nodeId
      ? path.edges.filter((e) => e.from === nodeId || e.to === nodeId).map((e) => e.id)
      : []

  const others = open.length - 1
  const extra = others > 0 ? ` · ${others} autre(s) incident(s) en cours` : ''
  const clock = tagClock(incident.openedAt)
  const kind = incident.severity === 'error' ? 'PANNE' : 'AVERTISSEMENT'

  return {
    message: `${where} : ${incident.summary}${extra}`,
    highlight: label,
    since: incident.openedAt,
    causeNodeId: nodeId,
    symptomNodeId: nodeId,
    brokenEdgeIds,
    causeTag: clock ? `${kind} ${clock}` : kind,
  }
}
