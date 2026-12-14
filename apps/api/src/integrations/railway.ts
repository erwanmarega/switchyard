import { defineIntegration } from '@switchyard/plugin-sdk'
import type { Check, CheckResult, IntegrationContext } from '@switchyard/plugin-sdk'
import { z } from 'zod'

const ENDPOINT = 'https://backboard.railway.com/graphql/v2'
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const STALE_DEPLOYMENT_MS = 30 * 60 * 1000
// 15 entries of ~480 bytes worst case stay under the runner's 8 KB details cap.
const MAX_LISTED_SERVICES = 15
const MAX_NAMES_IN_MESSAGE = 5

// Query documents are constants: inputs only ever travel in `variables`. Never send a mutation.
export const PROJECT_TOKEN_QUERY = 'query { projectToken { projectId environmentId } }'
export const ENVIRONMENT_QUERY =
  'query environment($id: String!) { environment(id: $id) { id name serviceInstances { edges { node { id serviceName latestDeployment { id status createdAt } } } } } }'

const ID_RE = /^[A-Za-z0-9-]{1,64}$/
const STATUS_RE = /^[A-Z_]{1,32}$/
const SERVICE_NAME_RE = /^[\p{L}\p{N} ._-]{1,100}$/u
const NOT_AUTHORIZED_RE = /not authorized/i

const MASKED_NAME = '(nom masqué)'
const MSG_UNEXPECTED = 'Railway injoignable ou réponse inattendue.'
const MSG_AUTH = 'Token Railway invalide ou sans accès à ce projet.'
const MSG_RATE_LIMIT = 'Limite de requêtes Railway atteinte, nouvel essai au prochain passage.'

// Zod objects strip unknown fields by default: only the fields below survive parsing.
const envelopeSchema = z.object({
  data: z.unknown().nullish(),
  errors: z.array(z.object({ message: z.string().optional() }).nullable().catch(null)).nullish(),
})

const projectTokenSchema = z.object({
  projectToken: z.object({ projectId: z.string(), environmentId: z.string() }),
})

const serviceNodeSchema = z.object({
  id: z.string().optional(),
  serviceName: z.string().nullish(),
  latestDeployment: z
    .object({
      id: z.string().nullish(),
      status: z.string().nullish(),
      createdAt: z.string().nullish(),
    })
    .nullish(),
})

const environmentSchema = z.object({
  environment: z.object({
    serviceInstances: z.object({
      // Malformed edges become null and are skipped.
      edges: z.array(z.object({ node: serviceNodeSchema }).nullable().catch(null)),
    }),
  }),
})

interface ServiceSnapshot {
  name: string
  status: string | null
  deploymentId: string | null
  createdAt: number | null
}

type ClientResult<T> = { ok: true; data: T } | { ok: false; result: CheckResult }

function result(
  checkId: string,
  status: CheckResult['status'],
  message: string,
  details?: Record<string, unknown>,
): CheckResult {
  return {
    checkId,
    status,
    message,
    ...(details ? { details } : {}),
    checkedAt: new Date().toISOString(),
  }
}

async function railwayQuery<T>(
  checkId: string,
  ctx: IntegrationContext,
  query: string,
  variables: Record<string, string>,
  schema: z.ZodType<T>,
): Promise<ClientResult<T>> {
  const fail = (
    status: CheckResult['status'],
    message: string,
    httpStatus?: number,
  ): ClientResult<T> => ({
    ok: false,
    result: result(checkId, status, message, httpStatus === undefined ? undefined : { httpStatus }),
  })

  const token = ctx.credentials.token
  if (!token) return fail('unknown', 'Configuration invalide.')

  let response: Response
  try {
    response = await ctx.fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'project-access-token': token,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      signal: ctx.signal,
    })
  } catch {
    return fail('unknown', MSG_UNEXPECTED)
  }

  const httpStatus = response.status
  if (httpStatus === 401 || httpStatus === 403) {
    ctx.logger.warn('Railway API refused the request', { httpStatus })
    return fail('error', MSG_AUTH, httpStatus)
  }
  if (httpStatus === 429) return fail('unknown', MSG_RATE_LIMIT, httpStatus)
  if (httpStatus < 200 || httpStatus >= 300) {
    ctx.logger.warn('Railway API unexpected status', { httpStatus })
    return fail('unknown', MSG_UNEXPECTED, httpStatus)
  }

  let body: unknown
  try {
    body = await ctx.readJson(response, MAX_RESPONSE_BYTES)
  } catch {
    return fail('unknown', MSG_UNEXPECTED, httpStatus)
  }

  const envelope = envelopeSchema.safeParse(body)
  if (!envelope.success) return fail('unknown', MSG_UNEXPECTED, httpStatus)

  const errors = envelope.data.errors
  if (errors && errors.length > 0) {
    // GraphQL error messages are never echoed: only the authorization denial is recognized.
    if (errors.some((e) => e?.message !== undefined && NOT_AUTHORIZED_RE.test(e.message))) {
      ctx.logger.warn('Railway API refused the query', { httpStatus })
      return fail('error', MSG_AUTH, httpStatus)
    }
    ctx.logger.warn('Railway API returned GraphQL errors', { httpStatus })
    return fail('unknown', MSG_UNEXPECTED, httpStatus)
  }

  const parsed = schema.safeParse(envelope.data.data)
  if (!parsed.success) return fail('unknown', MSG_UNEXPECTED, httpStatus)
  return { ok: true, data: parsed.data }
}

async function fetchServices(
  checkId: string,
  ctx: IntegrationContext,
): Promise<ClientResult<ServiceSnapshot[]>> {
  const ids = await railwayQuery(checkId, ctx, PROJECT_TOKEN_QUERY, {}, projectTokenSchema)
  if (!ids.ok) return ids
  const { projectId, environmentId } = ids.data.projectToken
  // Ids come from the API: validate them before they are reused as variables.
  if (!ID_RE.test(projectId) || !ID_RE.test(environmentId)) {
    return { ok: false, result: result(checkId, 'unknown', MSG_UNEXPECTED) }
  }

  const env = await railwayQuery(
    checkId,
    ctx,
    ENVIRONMENT_QUERY,
    { id: environmentId },
    environmentSchema,
  )
  if (!env.ok) return env

  const services: ServiceSnapshot[] = []
  for (const edge of env.data.environment.serviceInstances.edges) {
    if (!edge) continue
    const { serviceName, latestDeployment } = edge.node
    const name = serviceName && SERVICE_NAME_RE.test(serviceName) ? serviceName : MASKED_NAME
    const status = latestDeployment?.status
    const createdAt = latestDeployment?.createdAt ? Date.parse(latestDeployment.createdAt) : NaN
    const deploymentId = latestDeployment?.id
    services.push({
      name,
      status: latestDeployment ? (status && STATUS_RE.test(status) ? status : 'UNKNOWN') : null,
      deploymentId: deploymentId && ID_RE.test(deploymentId) ? deploymentId : null,
      createdAt: Number.isFinite(createdAt) ? createdAt : null,
    })
  }
  return { ok: true, data: services }
}

/**
 * Both checks need the same snapshot (projectToken then environment: 2 requests). `credentials`
 * is the same frozen object for every check of one run and a new one for each run, so a WeakMap
 * keyed by it shares the snapshot within a run without any cross-run cache. Only successes stay
 * cached: a failed attempt (HTTP error, abort, timeout) is dropped so it cannot poison the other
 * check, which then retries once.
 */
const snapshots = new WeakMap<object, Promise<ClientResult<ServiceSnapshot[]>>>()

async function getServices(
  checkId: string,
  ctx: IntegrationContext,
): Promise<ClientResult<ServiceSnapshot[]>> {
  const cached = snapshots.get(ctx.credentials)
  if (cached) {
    const res = await cached
    if (res.ok) return res
  }
  const pending = fetchServices(checkId, ctx)
  snapshots.set(ctx.credentials, pending)
  try {
    const res = await pending
    if (!res.ok && snapshots.get(ctx.credentials) === pending) snapshots.delete(ctx.credentials)
    return res
  } catch (err) {
    if (snapshots.get(ctx.credentials) === pending) snapshots.delete(ctx.credentials)
    throw err
  }
}

const FAILED_STATUSES = new Set(['FAILED', 'CRASHED'])
const IN_PROGRESS_STATUSES = new Set([
  'BUILDING',
  'DEPLOYING',
  'QUEUED',
  'WAITING',
  'INITIALIZING',
  'NEEDS_APPROVAL',
])
const HEALTHY_STATUSES = new Set(['SUCCESS', 'SLEEPING'])
const INACTIVE_STATUSES = new Set(['REMOVED', 'REMOVING', 'SKIPPED'])

type Level = 'ok' | 'warning' | 'error'
const RANK: Record<Level, number> = { ok: 0, warning: 1, error: 2 }

function classify(service: ServiceSnapshot, now: number): Level {
  const status = service.status
  if (status === null) return 'ok'
  if (FAILED_STATUSES.has(status)) return 'error'
  if (HEALTHY_STATUSES.has(status)) return 'ok'
  // Removed/skipped deployments are reported by the services-inactive check.
  if (INACTIVE_STATUSES.has(status)) return 'ok'
  if (IN_PROGRESS_STATUSES.has(status)) {
    const fresh = service.createdAt !== null && now - service.createdAt < STALE_DEPLOYMENT_MS
    return fresh ? 'ok' : 'warning'
  }
  return 'warning'
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count > 1 ? pluralForm : singular}`
}

function nameList(names: string[]): string {
  const shown = names.slice(0, MAX_NAMES_IN_MESSAGE).join(', ')
  return names.length > MAX_NAMES_IN_MESSAGE ? `${shown}…` : shown
}

function createDeploymentsCheck(now: () => number): Check {
  const id = 'deployments'
  return {
    id,
    title: 'Déploiements des services',
    async run(ctx) {
      const res = await getServices(id, ctx)
      if (!res.ok) return { ...res.result, checkId: id }

      if (res.data.length === 0) {
        return result(id, 'warning', 'Aucun service dans cet environnement.')
      }
      const deployed = res.data.filter((s) => s.status !== null)
      if (deployed.length === 0) {
        return result(id, 'warning', 'Aucun déploiement dans cet environnement.')
      }

      const current = now()
      const levels = deployed.map((s) => classify(s, current))
      const namesAt = (level: Level) =>
        deployed.filter((_, i) => levels[i] === level).map((s) => s.name)
      const errored = namesAt('error')
      const warned = namesAt('warning')

      const listed = deployed.slice(0, MAX_LISTED_SERVICES).map((s) => ({
        name: s.name,
        status: s.status,
        ...(s.deploymentId ? { deploymentId: s.deploymentId } : {}),
        ...(s.createdAt !== null && !Number.isNaN(new Date(s.createdAt).getTime())
          ? { createdAt: new Date(s.createdAt).toISOString() }
          : {}),
      }))
      const details = { services: listed, total: deployed.length }

      const worst = levels.reduce<Level>((a, b) => (RANK[b] > RANK[a] ? b : a), 'ok')
      if (worst === 'error') {
        const message = `${plural(errored.length, 'service en échec', 'services en échec')} : ${nameList(errored)}.`
        return result(id, 'error', message, details)
      }
      if (worst === 'warning') {
        const message = `${plural(warned.length, 'service à vérifier', 'services à vérifier')} : ${nameList(warned)}.`
        return result(id, 'warning', message, details)
      }
      const inProgress = deployed.some(
        (s) => s.status !== null && IN_PROGRESS_STATUSES.has(s.status),
      )
      return result(
        id,
        'ok',
        inProgress ? 'Un déploiement est en cours.' : 'Tous les services sont déployés.',
        details,
      )
    },
  }
}

const servicesInactiveCheck: Check = {
  id: 'services-inactive',
  title: 'Services arrêtés ou supprimés',
  async run(ctx) {
    const id = 'services-inactive'
    const res = await getServices(id, ctx)
    if (!res.ok) return { ...res.result, checkId: id }

    const inactive = res.data.filter((s) => s.status === null || INACTIVE_STATUSES.has(s.status))
    if (inactive.length === 0) return result(id, 'ok', 'Aucun service arrêté ou supprimé.')

    const names = inactive.map((s) => s.name)
    const message = `${plural(names.length, 'service arrêté ou supprimé', 'services arrêtés ou supprimés')} : ${nameList(names)}.`
    return result(id, 'warning', message, {
      services: inactive
        .slice(0, MAX_LISTED_SERVICES)
        .map((s) => ({ name: s.name, status: s.status ?? 'NO_DEPLOYMENT' })),
      total: inactive.length,
    })
  },
}

export interface RailwayIntegrationOptions {
  now?: () => number
}

export function createRailwayIntegration({
  now = () => Date.now(),
}: RailwayIntegrationOptions = {}) {
  return defineIntegration({
    id: 'railway',
    name: 'Railway',
    allowedHosts: ['backboard.railway.com'],
    // POST is only used for read-only GraphQL queries.
    allowedMethods: ['POST'],
    credentialsSchema: [
      {
        key: 'token',
        label: 'Token de projet Railway',
        secret: true,
        help: "Railway → ton projet → Settings → Tokens → choisis l'environnement à surveiller (souvent production) → Create. Il faut un token de projet, pas un token de compte. Copie-le tout de suite : il ne s'affiche qu'une fois.",
        helpUrl: 'https://railway.com/dashboard',
      },
    ],
    checks: [createDeploymentsCheck(now), servicesInactiveCheck],
  })
}

export const railwayIntegration = createRailwayIntegration()
