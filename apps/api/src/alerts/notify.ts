import nodemailer from 'nodemailer'

export type AlertKind = 'opened' | 'escalated' | 'resolved' | 'test'

export interface AlertMessage {
  kind: AlertKind
  severity: 'warning' | 'error' | 'ok'
  projectId: string
  projectName: string
  /** Empty for `test`. */
  connectionLabel: string
  /** Empty for `test`. */
  integrationName: string
  checks: Array<{
    title: string
    status: 'ok' | 'warning' | 'error' | 'unknown'
    message: string
  }>
  /** ISO timestamp. */
  at: string
}

/** Delivery failure. The message is generic on purpose: never a URL, token or SMTP detail. */
export class AlertDeliveryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AlertDeliveryError'
  }
}

const DISCORD_HOSTS = new Set([
  'discord.com',
  'discordapp.com',
  'ptb.discord.com',
  'canary.discord.com',
])
const DISCORD_PATH = /^\/api\/webhooks\/\d{1,25}\/[A-Za-z0-9_-]{1,100}$/

export function isDiscordWebhookUrl(value: string): boolean {
  if (typeof value !== 'string' || value.length > 300 || !URL.canParse(value)) return false
  const url = new URL(value)
  return (
    url.protocol === 'https:' &&
    DISCORD_HOSTS.has(url.hostname) &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    // Reject a raw "?" or "#" that the URL parser would have normalised away (empty query/hash).
    !/[?#]/.test(value) &&
    DISCORD_PATH.test(url.pathname)
  )
}

// eslint-disable-next-line no-control-regex
const HAS_CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
const SINGLE_MAILBOX = /^[^\s@,;<>"()[\]\\:]+@[^\s@,;<>"()[\]\\:]+\.[^\s@,;<>"()[\]\\:]+$/

/** True only for exactly one plain `local@domain.tld` mailbox (no lists, names or quoting). */
export function isSingleMailbox(value: string): boolean {
  return (
    typeof value === 'string' &&
    value.length <= 254 &&
    !HAS_CONTROL_CHARS.test(value) &&
    SINGLE_MAILBOX.test(value)
  )
}

export interface Mailer {
  send(mail: {
    from: string
    to: string
    subject: string
    text: string
    html: string
  }): Promise<void>
}

const SMTP_TIMEOUT_MS = 10_000

export function createSmtpMailer(smtpUrl: string): Mailer {
  const transport = nodemailer.createTransport({
    url: smtpUrl,
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  })
  return {
    async send(mail) {
      await transport.sendMail(mail)
    },
  }
}

export interface Notifier {
  readonly emailEnabled: boolean
  sendDiscord(webhookUrl: string, message: AlertMessage, signal?: AbortSignal): Promise<void>
  sendEmail(to: string, message: AlertMessage, signal?: AbortSignal): Promise<void>
}

const DEFAULT_TIMEOUT_MS = 10_000

// Discord embed limits.
const MAX_TITLE = 256
const MAX_DESCRIPTION = 4096
const MAX_FIELDS = 25
const MAX_FIELD_NAME = 256
const MAX_FIELD_VALUE = 1024
const MAX_EMBED_TOTAL = 6000

const COLORS = { ok: 0x2ecc71, warning: 0xe67e22, error: 0xe74c3c } as const
const STATUS_LABELS = {
  ok: 'OK',
  warning: 'Avertissement',
  error: 'Erreur',
  unknown: 'Inconnu',
} as const

function truncate(value: string, max: number): string {
  if (value.length <= max) return value
  let out = Array.from(value.slice(0, max - 1)).join('')
  // Do not leave a dangling lone surrogate or an escape backslash that would escape the ellipsis.
  out = out.replace(/[\ud800-\udbff]$/, '')
  const trailing = /\\*$/.exec(out)?.[0].length ?? 0
  if (trailing % 2 === 1) out = out.slice(0, -1)
  return `${out}…`
}

/** Escapes Discord markdown and defuses mentions in user-controlled text. */
function escapeDiscord(value: string): string {
  return value
    .replace(/[\\*_~`|>[\]()#<]/g, '\\$&')
    .replace(/@/g, '@​')
    .replace(/[\r\n]+/g, ' ')
}

function titleFor(m: AlertMessage): { discord: string; plain: string } {
  const label = m.connectionLabel
  switch (m.kind) {
    case 'test':
      return { discord: 'Test des alertes Switchyard', plain: 'Test des alertes' }
    case 'resolved':
      return { discord: `✅ Résolu : ${label}`, plain: 'Résolu' }
    case 'escalated':
      return m.severity === 'error'
        ? { discord: `🔴 Panne aggravée : ${label}`, plain: 'Panne aggravée' }
        : { discord: `🟠 Dégradation aggravée : ${label}`, plain: 'Dégradation aggravée' }
    default:
      return m.severity === 'error'
        ? { discord: `🔴 Panne : ${label}`, plain: 'Panne' }
        : { discord: `🟠 Avertissement : ${label}`, plain: 'Avertissement' }
  }
}

function dashboardLink(publicAppUrl: string | undefined, projectId: string): string | null {
  if (!publicAppUrl) return null
  return `${publicAppUrl.replace(/\/+$/, '')}/dashboard/${encodeURIComponent(projectId)}`
}

function buildDiscordPayload(m: AlertMessage, publicAppUrl: string | undefined) {
  const link = dashboardLink(publicAppUrl, m.projectId)
  const title = truncate(
    m.kind === 'test'
      ? titleFor(m).discord
      : titleFor({ ...m, connectionLabel: escapeDiscord(m.connectionLabel) }).discord,
    MAX_TITLE,
  )
  const descriptionParts =
    m.kind === 'test'
      ? [`Projet : **${escapeDiscord(m.projectName)}**`]
      : [
          `Projet : **${escapeDiscord(m.projectName)}**`,
          `Intégration : ${escapeDiscord(m.integrationName)}`,
        ]
  const description = truncate(descriptionParts.join('\n'), MAX_DESCRIPTION)
  const fields = m.checks.slice(0, MAX_FIELDS).map((c) => ({
    name: truncate(escapeDiscord(c.title) || '—', MAX_FIELD_NAME),
    value: truncate(
      `${STATUS_LABELS[c.status]}${c.message ? ` · ${escapeDiscord(c.message)}` : ''}`,
      MAX_FIELD_VALUE,
    ),
  }))
  // Total embed size (title + description + field names/values) must stay <= 6000.
  let total = title.length + description.length
  const kept: typeof fields = []
  for (const f of fields) {
    const size = f.name.length + f.value.length
    if (total + size > MAX_EMBED_TOTAL) break
    total += size
    kept.push(f)
  }
  const embed: Record<string, unknown> = {
    title,
    description,
    color: COLORS[m.severity],
    fields: kept,
    timestamp: m.at,
  }
  if (link) embed.url = link
  return { allowed_mentions: { parse: [] as string[] }, embeds: [embed] }
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g

function buildSubject(m: AlertMessage): string {
  const { plain } = titleFor(m)
  const parts = [m.projectName, m.connectionLabel].filter((p) => p.trim() !== '')
  const raw = `[Switchyard] ${plain}${parts.length ? ` : ${parts.join(' · ')}` : ''}`
  return truncate(raw.replace(CONTROL_CHARS, ' ').replace(/ {2,}/g, ' ').trim(), 200)
}

function buildEmail(m: AlertMessage, publicAppUrl: string | undefined) {
  const { plain } = titleFor(m)
  const link = dashboardLink(publicAppUrl, m.projectId)
  const when = m.at

  const textLines = [`${plain}`, '', `Projet : ${m.projectName}`]
  if (m.kind !== 'test') {
    textLines.push(`Connexion : ${m.connectionLabel}`, `Intégration : ${m.integrationName}`)
  }
  textLines.push(`Date : ${when}`)
  if (m.checks.length > 0) {
    textLines.push('', 'Vérifications :')
    for (const c of m.checks) {
      textLines.push(
        `- ${c.title} : ${STATUS_LABELS[c.status]}${c.message ? ` · ${c.message}` : ''}`,
      )
    }
  }
  if (link) textLines.push('', `Tableau de bord : ${link}`)

  const color = { ok: '#16a34a', warning: '#d97706', error: '#dc2626' }[m.severity]
  const rows = m.checks
    .map(
      (c) =>
        `<li style="margin:4px 0"><strong>${escapeHtml(c.title)}</strong> : ${escapeHtml(
          STATUS_LABELS[c.status],
        )}${c.message ? ` · ${escapeHtml(c.message)}` : ''}</li>`,
    )
    .join('')
  const details = [
    `<p style="margin:0 0 4px">Projet : <strong>${escapeHtml(m.projectName)}</strong></p>`,
    m.kind === 'test'
      ? ''
      : `<p style="margin:0 0 4px">Connexion : ${escapeHtml(m.connectionLabel)} (${escapeHtml(m.integrationName)})</p>`,
    `<p style="margin:0 0 12px;color:#6b7280">${escapeHtml(when)}</p>`,
  ].join('')
  const html =
    `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:16px;color:#111827">` +
    `<h2 style="margin:0 0 12px;color:${color}">${escapeHtml(plain)}</h2>` +
    details +
    (rows ? `<ul style="padding-left:20px;margin:0 0 16px">${rows}</ul>` : '') +
    (link
      ? `<p><a href="${escapeHtml(link)}" style="color:#2563eb">Ouvrir le tableau de bord</a></p>`
      : '') +
    `</div>`
  return { text: textLines.join('\n'), html }
}

/** Rejects when `signal` aborts, so a stuck mailer cannot hold the caller. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(e instanceof Error ? e : new Error('mail error'))
      },
    )
  })
}

export function createNotifier(opts: {
  fetch?: typeof fetch
  mailer: Mailer | null
  from: string
  publicAppUrl?: string
  timeoutMs?: number
}): Notifier {
  const doFetch = opts.fetch ?? fetch
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const withTimeout = (signal?: AbortSignal) =>
    signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs)

  return {
    emailEnabled: opts.mailer !== null,

    async sendDiscord(webhookUrl, message, signal) {
      if (!isDiscordWebhookUrl(webhookUrl)) {
        throw new AlertDeliveryError('Invalid Discord webhook URL')
      }
      let status: number
      try {
        const res = await doFetch(webhookUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(buildDiscordPayload(message, opts.publicAppUrl)),
          redirect: 'error',
          signal: withTimeout(signal),
        })
        status = res.status
        // Drain the body so the connection can be reused; its content is never used.
        await res.body?.cancel().catch(() => undefined)
      } catch {
        throw new AlertDeliveryError('Discord delivery failed')
      }
      if (status < 200 || status >= 300) {
        throw new AlertDeliveryError(`Discord delivery failed (HTTP ${status})`)
      }
    },

    async sendEmail(to, message, signal) {
      if (!opts.mailer) throw new AlertDeliveryError('Email alerts are disabled')
      if (!isSingleMailbox(to)) throw new AlertDeliveryError('Invalid recipient')
      const { text, html } = buildEmail(message, opts.publicAppUrl)
      try {
        await raceAbort(
          opts.mailer.send({ from: opts.from, to, subject: buildSubject(message), text, html }),
          withTimeout(signal),
        )
      } catch {
        throw new AlertDeliveryError('Email delivery failed')
      }
    },
  }
}

/** In-memory sliding-window limiter: at most `max` messages per channel per `windowMs`. */
export function createChannelLimiter(opts: { max: number; windowMs: number; now?: () => number }): {
  take(channelId: string): boolean
} {
  const now = opts.now ?? Date.now
  const taken = new Map<string, number[]>()
  return {
    take(channelId) {
      const t = now()
      const recent = (taken.get(channelId) ?? []).filter((at) => t - at < opts.windowMs)
      if (recent.length >= opts.max) {
        taken.set(channelId, recent)
        return false
      }
      recent.push(t)
      taken.set(channelId, recent)
      // Bound memory: drop channels whose whole window has expired.
      if (taken.size > 1000) {
        for (const [id, list] of taken) {
          if (list.every((at) => t - at >= opts.windowMs)) taken.delete(id)
        }
      }
      return true
    },
  }
}
