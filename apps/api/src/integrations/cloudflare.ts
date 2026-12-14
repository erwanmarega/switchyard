import { defineIntegration } from '@switchyard/plugin-sdk'
import type { Check, CheckResult, IntegrationContext } from '@switchyard/plugin-sdk'
import { z } from 'zod'

const API_BASE = 'https://api.cloudflare.com/client/v4'
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000
const SSL_WARNING_DAYS = 14
const MAX_LISTED = 20

const ZONE_ID_PATTERN = '[a-f0-9]{32}'
const HOSTNAME_PATTERN = '[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?'
const TARGET_PATTERN = '[A-Za-z0-9.:-]{1,253}'
const ZONE_ID_RE = new RegExp(`^(?:${ZONE_ID_PATTERN})$`)
const HOSTNAME_RE = new RegExp(`^(?:${HOSTNAME_PATTERN})$`)
const TARGET_RE = new RegExp(`^(?:${TARGET_PATTERN})$`)
const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const STATUS_RE = /^[a-z_]{1,40}$/
const SETTING_VALUE_RE = /^[a-z_]{1,32}$/
const TLS_VERSION_RE = /^1\.[0-3]$/
const SETTINGS_PERMISSION = 'Zone Settings Read'

const MSG_UNEXPECTED = 'Cloudflare injoignable ou réponse inattendue.'
const MSG_INVALID_CONFIG = 'Configuration invalide.'

// Zod objects strip unknown fields by default: only the fields below survive parsing.
const envelopeSchema = z.object({
  success: z.boolean(),
  errors: z.array(z.object({ code: z.number().optional() }).catch({})).optional(),
  result: z.unknown(),
  result_info: z.object({ total_pages: z.number().optional() }).nullish(),
})

const zoneSchema = z.object({
  status: z.string().optional(),
  paused: z.boolean().optional(),
  name: z.string().optional(),
})

const packsSchema = z.array(
  z.object({
    status: z.string().optional(),
    certificates: z
      .array(z.object({ expires_on: z.string().nullish(), status: z.string().optional() }))
      .optional(),
  }),
)

const dnsSchema = z.array(
  z.object({
    type: z.string().optional(),
    name: z.string().optional(),
    content: z.string().optional(),
    proxied: z.boolean().optional().catch(undefined),
  }),
)

const settingSchema = z.object({
  value: z.unknown().optional(),
  time_remaining: z.number().optional().catch(undefined),
})

type Envelope = z.infer<typeof envelopeSchema>
type ZoneData = z.infer<typeof zoneSchema>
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

/** Linear regex plus label checks: rejects empty labels, `..`, edge hyphens, > 253 chars. */
function validHostname(value: string | undefined): value is string {
  if (value === undefined || value.length > 253 || !HOSTNAME_RE.test(value)) return false
  return value.split('.').every((label) => LABEL_RE.test(label))
}

function validTarget(value: string | undefined): value is string {
  return value !== undefined && TARGET_RE.test(value)
}

function normalizeTarget(value: string): string {
  return (value.endsWith('.') ? value.slice(0, -1) : value).toLowerCase()
}

/** 403 is a missing permission; 400/401 only count when the envelope carries an error code. */
async function looksLikePermissionError(
  ctx: IntegrationContext,
  response: Response,
): Promise<boolean> {
  if (response.status === 403) return true
  try {
    const parsed = envelopeSchema.safeParse(await ctx.readJson(response, MAX_RESPONSE_BYTES))
    return (
      parsed.success &&
      !parsed.data.success &&
      (parsed.data.errors ?? []).some((e) => typeof e.code === 'number')
    )
  } catch {
    return false
  }
}

async function cloudflareGet(
  checkId: string,
  ctx: IntegrationContext,
  path: string,
  query: Record<string, string>,
  opts: { missingPermission?: string } = {},
): Promise<ClientResult<Envelope>> {
  const fail = (
    status: CheckResult['status'],
    message: string,
    httpStatus?: number,
    errorCodes?: number[],
  ): ClientResult<Envelope> => {
    const details: Record<string, unknown> = {}
    if (httpStatus !== undefined) details.httpStatus = httpStatus
    if (errorCodes && errorCodes.length > 0) details.errorCodes = errorCodes
    return {
      ok: false,
      result: result(checkId, status, message, Object.keys(details).length ? details : undefined),
    }
  }

  const token = ctx.credentials.token
  if (!token) return fail('unknown', MSG_INVALID_CONFIG)

  const qs = new URLSearchParams(query).toString()
  const url = `${API_BASE}${path}${qs ? `?${qs}` : ''}`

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
  if (httpStatus === 429) {
    return fail(
      'unknown',
      'Limite de requêtes Cloudflare atteinte, nouvel essai au prochain passage.',
      httpStatus,
    )
  }
  const isAuth = httpStatus === 400 || httpStatus === 401 || httpStatus === 403
  if (isAuth || httpStatus === 404) {
    ctx.logger.warn('Cloudflare API refused the request', { httpStatus })
    if (isAuth && opts.missingPermission && (await looksLikePermissionError(ctx, response))) {
      return {
        ok: false,
        result: result(
          checkId,
          'warning',
          `Permission manquante : ajoute « ${opts.missingPermission} » au token pour activer cette vérification.`,
          { missingPermission: opts.missingPermission },
        ),
      }
    }
    return isAuth
      ? fail('error', 'Token Cloudflare invalide ou sans permission sur cette zone.', httpStatus)
      : fail('error', 'Zone Cloudflare introuvable.', httpStatus)
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    ctx.logger.warn('Cloudflare API unexpected status', { httpStatus })
    return fail('unknown', MSG_UNEXPECTED, httpStatus)
  }

  let body: unknown
  try {
    body = await ctx.readJson(response, MAX_RESPONSE_BYTES)
  } catch {
    return fail('unknown', MSG_UNEXPECTED, httpStatus)
  }

  const parsed = envelopeSchema.safeParse(body)
  if (!parsed.success) return fail('unknown', MSG_UNEXPECTED, httpStatus)
  if (!parsed.data.success) {
    const codes = (parsed.data.errors ?? [])
      .map((e) => e.code)
      .filter((c): c is number => typeof c === 'number' && Number.isInteger(c))
      .slice(0, 5)
    return fail('unknown', MSG_UNEXPECTED, httpStatus, codes)
  }
  return { ok: true, data: parsed.data }
}

function validZoneId(ctx: IntegrationContext): string | null {
  const zoneId = ctx.credentials.zoneId
  return zoneId !== undefined && ZONE_ID_RE.test(zoneId) ? zoneId : null
}

/** Config hostname, when set, must be valid. Returns undefined when unset, null when invalid. */
function configHostname(ctx: IntegrationContext): string | undefined | null {
  const hostname = ctx.credentials.hostname
  if (hostname === undefined || hostname === '') return undefined
  return validHostname(hostname) ? hostname : null
}

// `ctx.credentials` is one frozen object shared by all checks of a run, so successful zone
// responses are memoized per run. Failures are never cached: each check reports its own.
const zoneCache = new WeakMap<object, ZoneData>()

async function getZone(
  checkId: string,
  ctx: IntegrationContext,
  zoneId: string,
): Promise<ClientResult<ZoneData>> {
  const cached = zoneCache.get(ctx.credentials)
  if (cached) return { ok: true, data: cached }

  const res = await cloudflareGet(checkId, ctx, `/zones/${encodeURIComponent(zoneId)}`, {})
  if (!res.ok) return res
  const zone = zoneSchema.safeParse(res.data.result)
  if (!zone.success) return { ok: false, result: result(checkId, 'unknown', MSG_UNEXPECTED) }
  zoneCache.set(ctx.credentials, zone.data)
  return { ok: true, data: zone.data }
}

function createZoneStatusCheck(): Check {
  const id = 'zone-status'
  return {
    id,
    title: 'Zone active',
    async run(ctx) {
      const zoneId = validZoneId(ctx)
      if (!zoneId) return result(id, 'unknown', MSG_INVALID_CONFIG)

      const res = await getZone(id, ctx, zoneId)
      if (!res.ok) return res.result
      const zone = res.data

      const details: Record<string, unknown> = {}
      if (zone.status && STATUS_RE.test(zone.status)) details.status = zone.status
      if (typeof zone.paused === 'boolean') details.paused = zone.paused
      if (validHostname(zone.name)) details.zone = zone.name

      if (zone.status === 'moved') {
        return result(id, 'error', 'La zone a été déplacée hors de ce compte Cloudflare.', details)
      }
      if (zone.status === 'pending' || zone.status === 'initializing') {
        return result(
          id,
          'warning',
          'La zone n’est pas encore active : les serveurs de noms ne pointent pas encore vers Cloudflare.',
          details,
        )
      }
      if (zone.status !== 'active') {
        return result(id, 'warning', 'État de la zone Cloudflare inattendu.', details)
      }
      if (zone.paused !== false) {
        return result(
          id,
          'warning',
          'Cloudflare est en pause sur cette zone : le trafic ne passe plus par Cloudflare.',
          details,
        )
      }
      return result(id, 'ok', 'La zone Cloudflare est active.', details)
    },
  }
}

interface ZoneSetting {
  value: string | undefined
  timeRemaining: number | undefined
}

async function getSetting(
  checkId: string,
  ctx: IntegrationContext,
  zoneId: string,
  setting: string,
): Promise<ClientResult<ZoneSetting>> {
  const res = await cloudflareGet(
    checkId,
    ctx,
    `/zones/${encodeURIComponent(zoneId)}/settings/${setting}`,
    {},
    { missingPermission: SETTINGS_PERMISSION },
  )
  if (!res.ok) return res
  const parsed = settingSchema.safeParse(res.data.result)
  if (!parsed.success) return { ok: false, result: result(checkId, 'unknown', MSG_UNEXPECTED) }
  const { value, time_remaining: timeRemaining } = parsed.data
  return { ok: true, data: { value: typeof value === 'string' ? value : undefined, timeRemaining } }
}

const STATUS_RANK: Record<CheckResult['status'], number> = {
  ok: 0,
  unknown: 0,
  warning: 1,
  error: 2,
}

function createSslModeCheck(): Check {
  const id = 'ssl-mode'
  return {
    id,
    title: 'Chiffrement SSL/TLS',
    async run(ctx) {
      const zoneId = validZoneId(ctx)
      if (!zoneId) return result(id, 'unknown', MSG_INVALID_CONFIG)

      const sslRes = await getSetting(id, ctx, zoneId, 'ssl')
      if (!sslRes.ok) return sslRes.result
      const tlsRes = await getSetting(id, ctx, zoneId, 'min_tls_version')
      if (!tlsRes.ok) return tlsRes.result

      const ssl = sslRes.data.value
      const tls = tlsRes.data.value
      const details: Record<string, unknown> = {}
      if (ssl !== undefined && SETTING_VALUE_RE.test(ssl)) details.ssl = ssl
      if (tls !== undefined && TLS_VERSION_RE.test(tls)) details.minTlsVersion = tls

      let status: CheckResult['status']
      let message: string
      if (ssl === 'off') {
        status = 'error'
        message = "Le SSL est désactivé : le site n'est pas servi en HTTPS par Cloudflare."
      } else if (ssl === 'flexible') {
        status = 'warning'
        message =
          'Mode SSL Flexible : le trafic entre Cloudflare et ton serveur passe en clair. Passe en Full (strict).'
      } else if (ssl === 'full') {
        status = 'ok'
        message =
          "Mode SSL Full (le certificat du serveur n'est pas validé : Full (strict) est recommandé)."
      } else if (ssl === 'strict') {
        status = 'ok'
        message = 'Mode SSL Full (strict).'
      } else {
        status = 'warning'
        message = 'Mode SSL : valeur inattendue.'
      }

      if (tls === '1.0' || tls === '1.1') {
        if (STATUS_RANK[status] < STATUS_RANK.warning) status = 'warning'
        message += ' TLS 1.0/1.1 encore accepté : passe la version minimale à 1.2.'
      }
      return result(id, status, message, details)
    },
  }
}

function createZoneSettingsCheck(): Check {
  const id = 'zone-settings'
  return {
    id,
    title: 'Réglages oubliés',
    async run(ctx) {
      const zoneId = validZoneId(ctx)
      if (!zoneId) return result(id, 'unknown', MSG_INVALID_CONFIG)

      const dev = await getSetting(id, ctx, zoneId, 'development_mode')
      if (!dev.ok) return dev.result
      const sec = await getSetting(id, ctx, zoneId, 'security_level')
      if (!sec.ok) return sec.result
      const https = await getSetting(id, ctx, zoneId, 'always_use_https')
      if (!https.ok) return https.result

      const details: Record<string, unknown> = {}
      const keep = (key: string, value: string | undefined) => {
        if (value !== undefined && SETTING_VALUE_RE.test(value)) details[key] = value
      }
      keep('developmentMode', dev.data.value)
      keep('securityLevel', sec.data.value)
      keep('alwaysUseHttps', https.data.value)

      const warnings: string[] = []
      if (dev.data.value === 'on') {
        const left = dev.data.timeRemaining
        warnings.push(
          typeof left === 'number' && Number.isFinite(left) && left > 0
            ? `Le Development Mode est actif (cache désactivé) : il reste ${Math.ceil(left / 60)} min.`
            : 'Le Development Mode est actif (cache désactivé).',
        )
      }
      if (sec.data.value === 'under_attack') {
        warnings.push(
          'Le mode Under Attack est actif : les visiteurs voient une page de vérification.',
        )
      } else if (sec.data.value === 'off' || sec.data.value === 'essentially_off') {
        warnings.push('Le niveau de sécurité est désactivé.')
      }
      if (https.data.value === 'off') {
        warnings.push('Always Use HTTPS est désactivé : les visiteurs peuvent rester en HTTP.')
      }

      if (warnings.length === 0) return result(id, 'ok', 'Aucun réglage oublié.', details)
      return result(id, 'warning', warnings.join(' '), details)
    },
  }
}

function createSslCheck(now: () => number): Check {
  const id = 'ssl-certificate'
  return {
    id,
    title: 'Certificat SSL',
    async run(ctx) {
      const zoneId = validZoneId(ctx)
      if (!zoneId) return result(id, 'unknown', MSG_INVALID_CONFIG)

      const res = await cloudflareGet(
        id,
        ctx,
        `/zones/${encodeURIComponent(zoneId)}/ssl/certificate_packs`,
        { status: 'all', per_page: '50' },
      )
      if (!res.ok) return res.result
      const packs = packsSchema.safeParse(res.data.result)
      if (!packs.success) return result(id, 'unknown', MSG_UNEXPECTED)

      const totalPages = res.data.result_info?.total_pages
      const partial = typeof totalPages === 'number' && totalPages > 1

      const expiries: number[] = []
      let activePacks = 0
      const problems = new Set<string>()
      for (const pack of packs.data) {
        if (pack.status === 'active') {
          activePacks++
          for (const cert of pack.certificates ?? []) {
            const time = cert.expires_on ? Date.parse(cert.expires_on) : Number.NaN
            if (Number.isFinite(time)) expiries.push(time)
          }
        } else if (
          pack.status !== undefined &&
          STATUS_RE.test(pack.status) &&
          (pack.status === 'expired' || pack.status.endsWith('_timed_out'))
        ) {
          problems.add(pack.status)
        }
      }

      const details: Record<string, unknown> = {}
      if (partial) details.partial = true
      if (problems.size > 0) details.problemStatuses = [...problems].sort()
      const suffix = partial ? ' (résultat partiel)' : ''

      if (activePacks === 0) {
        return result(id, 'error', `Aucun certificat SSL actif sur cette zone${suffix}.`, details)
      }
      if (expiries.length === 0) {
        return result(
          id,
          'warning',
          `Date d’expiration du certificat SSL illisible${suffix}.`,
          details,
        )
      }

      const expires = Math.min(...expiries)
      const remaining = expires - now()
      details.expiresOn = new Date(expires).toISOString()
      details.daysLeft = Math.floor(remaining / DAY_MS)

      if (remaining <= 0) {
        return result(id, 'error', `Le certificat SSL a expiré${suffix}.`, details)
      }
      if (remaining < SSL_WARNING_DAYS * DAY_MS) {
        return result(
          id,
          'warning',
          `Le certificat SSL expire dans moins de ${SSL_WARNING_DAYS} jours${suffix}.`,
          details,
        )
      }
      if (problems.size > 0) {
        return result(
          id,
          'warning',
          `Un certificat SSL est expiré ou en échec de validation${suffix}.`,
          details,
        )
      }
      return result(id, 'ok', `Le certificat SSL est valide${suffix}.`, details)
    },
  }
}

function createDnsCheck(): Check {
  const id = 'dns-record'
  return {
    id,
    title: 'Enregistrement DNS',
    async run(ctx) {
      const zoneId = validZoneId(ctx)
      const configured = configHostname(ctx)
      const expectedRaw = ctx.credentials.expectedTarget
      const hasExpected = expectedRaw !== undefined && expectedRaw !== ''
      if (!zoneId || configured === null || (hasExpected && !validTarget(expectedRaw))) {
        return result(id, 'unknown', MSG_INVALID_CONFIG)
      }

      let hostname = configured
      if (hostname === undefined) {
        const zone = await getZone(id, ctx, zoneId)
        if (!zone.ok) return zone.result
        if (!validHostname(zone.data.name)) return result(id, 'unknown', MSG_UNEXPECTED)
        hostname = zone.data.name
      }

      const res = await cloudflareGet(id, ctx, `/zones/${encodeURIComponent(zoneId)}/dns_records`, {
        'name.exact': hostname,
        per_page: '100',
      })
      if (!res.ok) return res.result
      const parsed = dnsSchema.safeParse(res.data.result)
      if (!parsed.success) return result(id, 'unknown', MSG_UNEXPECTED)

      const records = parsed.data.filter(
        (r) => r.type === 'A' || r.type === 'AAAA' || r.type === 'CNAME',
      )
      if (records.length === 0) {
        return result(id, 'error', `Aucun enregistrement A, AAAA ou CNAME pour ${hostname}.`, {
          hostname,
        })
      }

      const listed = records
        .filter((r) => validTarget(r.content))
        .slice(0, MAX_LISTED)
        .map((r) => ({
          type: r.type,
          content: r.content,
          ...(typeof r.proxied === 'boolean' ? { proxied: r.proxied } : {}),
        }))
      const details: Record<string, unknown> = { hostname, records: listed }

      if (!hasExpected) {
        return result(
          id,
          'ok',
          `${hostname} a ${records.length} enregistrement(s) A, AAAA ou CNAME.`,
          details,
        )
      }

      details.expected = expectedRaw
      const wanted = normalizeTarget(expectedRaw)
      if (records.some((r) => r.content !== undefined && normalizeTarget(r.content) === wanted)) {
        return result(id, 'ok', `${hostname} pointe vers ${expectedRaw}.`, details)
      }
      details.found = listed.map((r) => r.content)
      return result(id, 'error', `${hostname} ne pointe plus vers ${expectedRaw}.`, details)
    },
  }
}

export interface CloudflareIntegrationOptions {
  now?: () => number
}

export function createCloudflareIntegration({
  now = () => Date.now(),
}: CloudflareIntegrationOptions = {}) {
  return defineIntegration({
    id: 'cloudflare',
    name: 'Cloudflare',
    allowedHosts: ['api.cloudflare.com'],
    credentialsSchema: [
      {
        key: 'token',
        label: 'Token API Cloudflare',
        secret: true,
        help: "Cloudflare → My Profile → API Tokens → Create Token → Start from scratch → Start with a Zone policy. Choisis ta zone et ajoute les permissions Zone Read, DNS Read, SSL and Certificates Read et Zone Settings Read. Copie-le tout de suite : il ne s'affiche qu'une fois.",
        helpUrl: 'https://dash.cloudflare.com/profile/api-tokens',
      },
      {
        key: 'zoneId',
        label: 'Zone (id)',
        secret: false,
        pattern: ZONE_ID_PATTERN,
        help: "Cloudflare → ton domaine → Overview → colonne de droite, section API → Zone ID (32 caractères). Attention à ne pas prendre l'Account ID.",
      },
      {
        key: 'hostname',
        label: 'Nom DNS à vérifier',
        secret: false,
        optional: true,
        pattern: HOSTNAME_PATTERN,
        help: 'Le nom à surveiller, par exemple www.mondomaine.fr. Laisse vide pour vérifier le domaine de la zone.',
      },
      {
        key: 'expectedTarget',
        label: 'Cible attendue (CNAME ou IP)',
        secret: false,
        optional: true,
        pattern: TARGET_PATTERN,
        help: "Cloudflare → ton domaine → DNS → Records → colonne Content de l'enregistrement A, AAAA ou CNAME de ce nom. Laisse vide pour vérifier seulement que l'enregistrement existe.",
      },
    ],
    checks: [
      createZoneStatusCheck(),
      createSslCheck(now),
      createDnsCheck(),
      createSslModeCheck(),
      createZoneSettingsCheck(),
    ],
  })
}

export const cloudflareIntegration = createCloudflareIntegration()
