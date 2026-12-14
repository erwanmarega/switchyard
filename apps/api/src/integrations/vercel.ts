import { defineIntegration } from '@switchyard/plugin-sdk'
import type { Check, CheckResult, IntegrationContext } from '@switchyard/plugin-sdk'
import { z } from 'zod'

const API_BASE = 'https://api.vercel.com'
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const STALE_BUILD_MS = 30 * 60 * 1000
const MAX_LISTED_KEYS = 50
const DOMAINS_PAGE_LIMIT = 100
const MAX_DOMAIN_CONFIG_CALLS = 10
const MAX_DOMAIN_DETAILS = 20
const MAX_DOMAIN_NAMES_IN_MESSAGE = 5
const FAILURES_WINDOW = 10

const PROJECT_ID_PATTERN = '[A-Za-z0-9][A-Za-z0-9._-]{0,99}'
const TEAM_ID_PATTERN = '[A-Za-z0-9][A-Za-z0-9_-]{0,99}'
const PROJECT_ID_RE = new RegExp(`^(?:${PROJECT_ID_PATTERN})$`)
const TEAM_ID_RE = new RegExp(`^(?:${TEAM_ID_PATTERN})$`)
const ERROR_CODE_RE = /^[A-Z0-9_]{1,64}$/
const STATE_RE = /^[A-Z_]{1,32}$/
const DEPLOYMENT_ID_RE = /^dpl_[A-Za-z0-9]{1,64}$/
const HOSTNAME_RE =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/
const CONFIGURED_BY_RE = /^[A-Za-z0-9-]{1,16}$/
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/

const MSG_UNEXPECTED = 'Vercel injoignable ou réponse inattendue.'

// Zod objects strip unknown fields by default: only the fields below survive parsing.
const deploymentsSchema = z.object({
  deployments: z.array(
    z.object({
      uid: z.string().optional(),
      readyState: z.string().optional(),
      state: z.string().optional(),
      created: z.number().optional(),
      errorCode: z.string().nullish(),
    }),
  ),
})

const domainsSchema = z.object({
  domains: z.array(
    z.object({
      name: z.string(),
      verified: z.boolean().optional(),
      redirect: z.string().nullish(),
      gitBranch: z.string().nullish(),
      customEnvironmentId: z.string().nullish(),
    }),
  ),
  pagination: z.object({ next: z.unknown().nullish() }).nullish(),
})

const domainConfigSchema = z.object({
  misconfigured: z.boolean(),
  configuredBy: z.string().nullish().catch(undefined),
  recommendedIPv4: z
    .array(z.object({ value: z.array(z.string()) }))
    .nullish()
    .catch(undefined),
  recommendedCNAME: z
    .array(z.object({ value: z.string() }))
    .nullish()
    .catch(undefined),
})

const envEntrySchema = z.object({
  key: z.string(),
  target: z.union([z.string(), z.array(z.string())]).nullish(),
  gitBranch: z.string().nullish(),
})

// Only these fields are kept from the response; `value` is dropped at parse time.
const envsSchema = z.union([
  z.object({
    // Malformed entries become null; valid ones are stripped to the fields above (no `value`).
    envs: z.array(envEntrySchema.nullable().catch(null)),
    pagination: z.object({ next: z.unknown().nullish() }).nullish(),
  }),
  envEntrySchema,
])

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

async function vercelGet<T>(
  checkId: string,
  ctx: IntegrationContext,
  path: string,
  query: Record<string, string>,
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
  const teamId = ctx.credentials.teamId
  if (!token) return fail('unknown', 'Configuration invalide.')
  if (teamId !== undefined && teamId !== '' && !TEAM_ID_RE.test(teamId)) {
    return fail('unknown', 'Configuration invalide.')
  }

  const params = new URLSearchParams(query)
  if (teamId) params.set('teamId', teamId)
  const url = `${API_BASE}${path}?${params.toString()}`

  let response: Response
  try {
    response = await ctx.fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: ctx.signal,
    })
  } catch {
    return fail('unknown', MSG_UNEXPECTED)
  }

  const httpStatus = response.status
  if (httpStatus === 401 || httpStatus === 403) {
    ctx.logger.warn('Vercel API refused the request', { httpStatus })
    return fail('error', 'Token Vercel invalide ou sans accès à ce projet.', httpStatus)
  }
  if (httpStatus === 404) return fail('error', 'Projet Vercel introuvable.', httpStatus)
  if (httpStatus === 429) {
    return fail(
      'unknown',
      'Limite de requêtes Vercel atteinte, nouvel essai au prochain passage.',
      httpStatus,
    )
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    ctx.logger.warn('Vercel API unexpected status', { httpStatus })
    return fail('unknown', MSG_UNEXPECTED, httpStatus)
  }

  let body: unknown
  try {
    body = await ctx.readJson(response, MAX_RESPONSE_BYTES)
  } catch {
    return fail('unknown', MSG_UNEXPECTED, httpStatus)
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) return fail('unknown', MSG_UNEXPECTED, httpStatus)
  return { ok: true, data: parsed.data }
}

function validProjectId(ctx: IntegrationContext): string | null {
  const projectId = ctx.credentials.projectId
  return projectId !== undefined && PROJECT_ID_RE.test(projectId) ? projectId : null
}

function toTargets(target: string | string[] | null | undefined): string[] {
  if (target === null || target === undefined) return []
  return Array.isArray(target) ? target : [target]
}

function createProductionDeploymentCheck(now: () => number): Check {
  const id = 'production-deployment'
  return {
    id,
    title: 'Dernier déploiement de production',
    async run(ctx) {
      const projectId = validProjectId(ctx)
      if (!projectId) return result(id, 'unknown', 'Configuration invalide.')

      const res = await vercelGet(
        id,
        ctx,
        '/v7/deployments',
        { projectId, target: 'production', limit: '1' },
        deploymentsSchema,
      )
      if (!res.ok) return res.result

      const deployment = res.data.deployments[0]
      if (!deployment) {
        return result(id, 'warning', 'Aucun déploiement de production trouvé.')
      }

      const state = deployment.readyState ?? deployment.state
      const details: Record<string, unknown> = {}
      if (deployment.uid && DEPLOYMENT_ID_RE.test(deployment.uid)) {
        details.deploymentId = deployment.uid
      }
      if (state && STATE_RE.test(state)) details.state = state
      const created = deployment.created
      const createdValid = typeof created === 'number' && Number.isFinite(created)
      if (createdValid) {
        const date = new Date(created)
        if (!Number.isNaN(date.getTime())) details.createdAt = date.toISOString()
      }

      switch (state) {
        case 'READY':
          return result(id, 'ok', 'Le dernier déploiement de production est en ligne.', details)
        case 'ERROR':
          if (deployment.errorCode && ERROR_CODE_RE.test(deployment.errorCode)) {
            details.errorCode = deployment.errorCode
          }
          return result(id, 'error', 'Le dernier déploiement de production a échoué.', details)
        case 'CANCELED':
          return result(
            id,
            'warning',
            'Le dernier déploiement de production a été annulé.',
            details,
          )
        case 'BUILDING':
        case 'QUEUED':
        case 'INITIALIZING': {
          const fresh = createdValid && now() - created < STALE_BUILD_MS
          return fresh
            ? result(id, 'ok', 'Un déploiement de production est en cours.', details)
            : result(
                id,
                'warning',
                'Un déploiement de production est bloqué depuis plus de 30 minutes.',
                details,
              )
        }
        default:
          return result(
            id,
            'warning',
            'État du dernier déploiement de production inattendu.',
            details,
          )
      }
    },
  }
}

const envPreviewOnlyCheck: Check = {
  id: 'env-preview-only',
  title: 'Variables preview absentes en production',
  async run(ctx) {
    const id = 'env-preview-only'
    const projectId = validProjectId(ctx)
    if (!projectId) return result(id, 'unknown', 'Configuration invalide.')

    const res = await vercelGet(
      id,
      ctx,
      `/v10/projects/${encodeURIComponent(projectId)}/env`,
      {},
      envsSchema,
    )
    if (!res.ok) return res.result

    const data = res.data
    let rawEnvs: unknown[]
    let partial = false
    if ('envs' in data && Array.isArray(data.envs)) {
      rawEnvs = data.envs
      const pagination = (data as { pagination?: { next?: unknown } | null }).pagination
      partial = pagination?.next !== null && pagination?.next !== undefined
    } else {
      rawEnvs = [data]
    }

    const preview = new Set<string>()
    const production = new Set<string>()
    for (const raw of rawEnvs) {
      const parsed = envEntrySchema.safeParse(raw)
      if (!parsed.success) continue
      // Pick only the needed fields: `value` is never read.
      const { key, target, gitBranch } = parsed.data
      const targets = toTargets(target)
      if (targets.includes('production')) production.add(key)
      if (targets.includes('preview') && !gitBranch) preview.add(key)
    }

    const missing = [...preview].filter((key) => !production.has(key)).sort()
    if (missing.length === 0) {
      return result(
        id,
        'ok',
        partial
          ? 'Aucune variable de preview manquante en production (résultat partiel).'
          : 'Toutes les variables de preview existent aussi en production.',
        partial ? { partial: true } : undefined,
      )
    }

    const listed = missing.filter((key) => ENV_KEY_RE.test(key)).slice(0, MAX_LISTED_KEYS)
    const details: Record<string, unknown> = { missing: listed, total: missing.length }
    if (partial) details.partial = true
    const suffix = partial ? ' (résultat partiel)' : ''
    const message = `${missing.length} variable(s) définie(s) en preview mais absente(s) en production${suffix}.`
    return result(id, 'warning', message, details)
  },
}

interface DomainEntry {
  name: string
  verified: boolean
  misconfigured?: boolean
  checked: boolean
  configuredBy?: string
  recommendedIPv4?: string
  recommendedCNAME?: string
}

function nameList(names: string[]): string {
  const shown = names.slice(0, MAX_DOMAIN_NAMES_IN_MESSAGE).join(', ')
  return names.length > MAX_DOMAIN_NAMES_IN_MESSAGE ? `${shown}, …` : shown
}

const domainsCheck: Check = {
  id: 'domains',
  title: 'Domaines du projet',
  async run(ctx) {
    const id = 'domains'
    const projectId = validProjectId(ctx)
    if (!projectId) return result(id, 'unknown', 'Configuration invalide.')

    const list = await vercelGet(
      id,
      ctx,
      `/v9/projects/${encodeURIComponent(projectId)}/domains`,
      { limit: String(DOMAINS_PAGE_LIMIT) },
      domainsSchema,
    )
    if (!list.ok) return list.result
    const partial = list.data.pagination?.next !== null && list.data.pagination?.next !== undefined

    const verifiedByName = new Map<string, boolean>()
    let invalid = 0
    for (const domain of list.data.domains) {
      if (domain.redirect || domain.gitBranch || domain.customEnvironmentId) continue
      if (domain.name.startsWith('*.')) continue
      if (!HOSTNAME_RE.test(domain.name)) {
        invalid += 1
        continue
      }
      verifiedByName.set(domain.name, domain.verified !== false)
    }

    const names = [...verifiedByName.keys()].sort()
    if (names.length === 0) {
      const details: Record<string, unknown> = { domains: [], total: 0 }
      if (partial) details.partial = true
      if (invalid > 0) details.invalid = invalid
      return result(id, 'ok', 'Aucun domaine de production personnalisé.', details)
    }

    const entries: DomainEntry[] = []
    let refused = 0
    for (const [index, name] of names.entries()) {
      const verified = verifiedByName.get(name) === true
      if (index >= MAX_DOMAIN_CONFIG_CALLS) {
        entries.push({ name, verified, checked: false })
        continue
      }
      if (ctx.signal?.aborted) return result(id, 'unknown', MSG_UNEXPECTED)

      const config = await vercelGet(
        id,
        ctx,
        `/v6/domains/${encodeURIComponent(name)}/config`,
        {},
        domainConfigSchema,
      )
      if (!config.ok) {
        const httpStatus = config.result.details?.httpStatus
        if (httpStatus === 403 || httpStatus === 404) {
          entries.push({ name, verified, checked: false })
          refused += 1
          continue
        }
        return config.result
      }

      const entry: DomainEntry = {
        name,
        verified,
        misconfigured: config.data.misconfigured,
        checked: true,
      }
      if (config.data.misconfigured) {
        const by = config.data.configuredBy
        if (by && CONFIGURED_BY_RE.test(by)) entry.configuredBy = by
        const ip = config.data.recommendedIPv4?.[0]?.value[0]
        if (ip && IPV4_RE.test(ip)) entry.recommendedIPv4 = ip
        const cname = config.data.recommendedCNAME?.[0]?.value.replace(/\.$/, '').toLowerCase()
        if (cname && HOSTNAME_RE.test(cname)) entry.recommendedCNAME = cname
      }
      entries.push(entry)
    }

    const checked = entries.filter((e) => e.checked)
    const detailEntries = entries.slice(0, MAX_DOMAIN_DETAILS)
    const details: Record<string, unknown> = { domains: detailEntries, total: names.length }
    if (partial) details.partial = true
    if (invalid > 0) details.invalid = invalid

    if (checked.length === 0) {
      return result(
        id,
        'unknown',
        refused > 0 ? 'Configuration des domaines non vérifiable avec ce token.' : MSG_UNEXPECTED,
        details,
      )
    }

    const bad = checked.filter((e) => e.misconfigured).map((e) => e.name)
    const unverified = entries.filter((e) => !e.verified).map((e) => e.name)
    const unchecked = entries.length - checked.length
    const suffix = partial ? ' (résultat partiel)' : ''

    const parts: string[] = []
    if (bad.length > 0) {
      parts.push(
        bad.length === 1
          ? `${bad[0]} est mal configuré (DNS ou certificat).`
          : `${bad.length} domaines mal configurés (DNS ou certificat) : ${nameList(bad)}.`,
      )
    }
    if (unverified.length > 0) {
      parts.push(
        unverified.length === 1
          ? `Domaine non vérifié : ${unverified[0]}.`
          : `${unverified.length} domaines non vérifiés : ${nameList(unverified)}.`,
      )
    }
    if (parts.length === 0) {
      parts.push(checked.length === 1 ? '1 domaine OK.' : `${checked.length} domaines OK.`)
    }
    if (unchecked > 0) {
      parts.push(
        unchecked === 1 ? '1 domaine non vérifiable.' : `${unchecked} domaines non vérifiables.`,
      )
    }

    const status = bad.length > 0 ? 'error' : unverified.length > 0 ? 'warning' : 'ok'
    return result(id, status, parts.join(' ') + suffix, details)
  },
}

function createProductionFailuresCheck(): Check {
  const id = 'production-failures'
  return {
    id,
    title: 'Échecs de production en série',
    async run(ctx) {
      const projectId = validProjectId(ctx)
      if (!projectId) return result(id, 'unknown', 'Configuration invalide.')

      const res = await vercelGet(
        id,
        ctx,
        '/v7/deployments',
        { projectId, target: 'production', limit: String(FAILURES_WINDOW) },
        deploymentsSchema,
      )
      if (!res.ok) return res.result

      let failures = 0
      let lastReady: z.infer<typeof deploymentsSchema>['deployments'][number] | undefined
      for (const deployment of res.data.deployments) {
        const state = deployment.readyState ?? deployment.state
        if (state === 'READY') {
          lastReady = deployment
          break
        }
        if (state === 'ERROR') failures += 1
        // Any other state (in progress, canceled, ...) neither extends nor breaks the streak.
      }

      const details: Record<string, unknown> = { consecutiveFailures: failures }
      if (lastReady) {
        const created = lastReady.created
        if (typeof created === 'number' && Number.isFinite(created)) {
          const date = new Date(created)
          if (!Number.isNaN(date.getTime())) details.lastReadyAt = date.toISOString()
        }
        if (lastReady.uid && DEPLOYMENT_ID_RE.test(lastReady.uid)) {
          details.lastReadyId = lastReady.uid
        }
      }

      if (failures === 0) return result(id, 'ok', "Pas d'échec récent en production.", details)
      if (failures < 3) {
        return result(
          id,
          'warning',
          `${failures} déploiement(s) de production en échec depuis le dernier réussi.`,
          details,
        )
      }
      const atLeast = !lastReady && res.data.deployments.length >= FAILURES_WINDOW
      const count = atLeast ? `Au moins ${failures}` : String(failures)
      return result(
        id,
        'error',
        `${count} déploiements de production en échec d'affilée : la production tourne sur une ancienne version.`,
        details,
      )
    },
  }
}

export interface VercelIntegrationOptions {
  now?: () => number
}

export function createVercelIntegration({ now = () => Date.now() }: VercelIntegrationOptions = {}) {
  return defineIntegration({
    id: 'vercel',
    name: 'Vercel',
    allowedHosts: ['api.vercel.com'],
    credentialsSchema: [
      {
        key: 'token',
        label: 'Token d’accès Vercel',
        secret: true,
        help: "Vercel → avatar → Account Settings → Tokens → Create. Limite le scope à ton équipe et choisis une date d'expiration. Copie-le tout de suite : Vercel ne l'affiche qu'une fois.",
        helpUrl: 'https://vercel.com/account/settings/tokens',
      },
      {
        key: 'projectId',
        label: 'Projet (id ou nom)',
        secret: false,
        pattern: PROJECT_ID_PATTERN,
        help: 'Vercel → ton projet → Settings → General → Project ID (commence par prj_).',
      },
      {
        key: 'teamId',
        label: 'Équipe (id)',
        secret: false,
        optional: true,
        pattern: TEAM_ID_PATTERN,
        help: 'Vercel → Team Settings → General → Team ID (commence par team_). Inutile si le token est déjà limité à cette équipe.',
      },
    ],
    checks: [
      createProductionDeploymentCheck(now),
      envPreviewOnlyCheck,
      domainsCheck,
      createProductionFailuresCheck(),
    ],
  })
}

export const vercelIntegration = createVercelIntegration()
