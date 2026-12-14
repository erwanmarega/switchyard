import { randomUUID } from 'node:crypto'
import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { isDiscordWebhookUrl, type Notifier } from '../alerts/notify.js'
import { sealAlertSecret } from '../alerts/secrets.js'
import type { AlertService } from '../alerts/service.js'
import type { SecretBox } from '../crypto/secrets.js'
import { LimitError, type AlertChannelRecord, type Store } from '../store/types.js'
import { parseBody, parseParams, sendInvalid, trimmed, uuid } from './util.js'

const PROJECT_NOT_FOUND = 'Projet introuvable.'
const NOT_FOUND = "Canal d'alerte introuvable."
const EMAIL_DISABLED = "L'envoi d'emails n'est pas configuré sur ce serveur."
const EMAIL_UNVERIFIED = 'Confirme ton adresse email pour recevoir des alertes par email.'
const EMAIL_UNVERIFIED_DESTINATION = 'Adresse email non confirmée'
const INVALID_WEBHOOK = [{ path: 'webhookUrl', message: 'URL de webhook Discord invalide.' }]

const projectParams = z.strictObject({ projectId: uuid })
const channelParams = z.strictObject({ projectId: uuid, channelId: uuid })
// Length is capped here; the full shape is checked by `isDiscordWebhookUrl` (value never echoed).
const webhookUrl = z.string().max(300)
const createBody = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('discord'), label: trimmed(100), webhookUrl }),
  z.strictObject({ kind: z.literal('email'), label: trimmed(100) }),
])
const CURSOR_ID = z.uuid()
/** Opaque to clients: `${openedAt}_${id}` (an ISO timestamp never contains an underscore). */
const encodeCursor = (i: { openedAt: string; id: string }) => `${i.openedAt}_${i.id}`
const cursor = z
  .string()
  .max(100)
  .transform((raw, ctx) => {
    const parts = raw.split('_')
    const at = parts[0] ?? ''
    const id = CURSOR_ID.safeParse(parts[1])
    if (
      parts.length === 2 &&
      z.iso.datetime({ offset: true }).safeParse(at).success &&
      id.success
    ) {
      return { openedAt: at, id: id.data.toLowerCase() }
    }
    ctx.addIssue({ code: 'custom', message: 'Curseur invalide.' })
    return z.NEVER
  })
const incidentsQuery = z.strictObject({
  state: z.enum(['open', 'all']).default('open'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: cursor.optional(),
})
const patchBody = z
  .strictObject({
    label: trimmed(100).optional(),
    enabled: z.boolean().optional(),
    webhookUrl: webhookUrl.optional(),
  })
  .refine((v) => v.label !== undefined || v.enabled !== undefined || v.webhookUrl !== undefined, {
    message: 'Au moins un champ est requis (label, enabled ou webhookUrl).',
  })

export const alertChannelRoutes =
  (store: Store, box: SecretBox, notifier: Notifier, alerts: AlertService): FastifyPluginAsync =>
  async (app) => {
    const opts = { preHandler: app.requireAuth }

    /** Public shape: never includes the webhook URL, the ciphertext or any secret value. */
    const present = (c: AlertChannelRecord, verifiedEmail: string | null) => ({
      id: c.id,
      projectId: c.projectId,
      kind: c.kind,
      label: c.label,
      enabled: c.enabled,
      destination:
        c.kind === 'email' ? (verifiedEmail ?? EMAIL_UNVERIFIED_DESTINATION) : 'Webhook Discord',
      lastDeliveryAt: c.lastDeliveryAt,
      lastDeliveryOk: c.lastDeliveryOk,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    })

    app.get('/api/projects/:projectId/alert-channels', opts, async (request, reply) => {
      const p = parseParams(projectParams, request.params, reply, PROJECT_NOT_FOUND)
      if (!p) return reply
      const userId = request.user!.id
      const list = await store.listAlertChannels(userId, p.projectId)
      if (!list) return reply.code(404).send({ error: PROJECT_NOT_FOUND })
      const verified = await store.getVerifiedAccountEmail(userId)
      return {
        channels: list.map((c) => present(c, verified)),
        emailAvailable: notifier.emailEnabled,
        accountEmail: verified ?? '',
        emailVerified: verified !== null,
      }
    })

    app.post('/api/projects/:projectId/alert-channels', opts, async (request, reply) => {
      const p = parseParams(projectParams, request.params, reply, PROJECT_NOT_FOUND)
      if (!p) return reply
      const data = parseBody(createBody, request.body, reply)
      if (!data) return reply
      const userId = request.user!.id
      const id = randomUUID()

      const config: Record<string, string> = {}
      let secret: string | null = null
      if (data.kind === 'discord') {
        if (!isDiscordWebhookUrl(data.webhookUrl)) return sendInvalid(reply, INVALID_WEBHOOK)
        secret = sealAlertSecret(box, data.webhookUrl, id, userId)
      } else {
        if (!notifier.emailEnabled) return reply.code(400).send({ error: EMAIL_DISABLED })
        // The recipient is never stored: it is the confirmed account address, resolved at send time.
        if ((await store.getVerifiedAccountEmail(userId)) === null) {
          return reply.code(400).send({ error: EMAIL_UNVERIFIED })
        }
      }
      try {
        const channel = await store.createAlertChannel(userId, p.projectId, {
          id,
          kind: data.kind,
          label: data.label,
          config,
          secret,
          enabled: true,
        })
        if (!channel) return reply.code(404).send({ error: PROJECT_NOT_FOUND })
        const verified = data.kind === 'email' ? await store.getVerifiedAccountEmail(userId) : null
        return reply.code(201).send({ channel: present(channel, verified) })
      } catch (err) {
        if (err instanceof LimitError) return reply.code(409).send({ error: err.message })
        throw err
      }
    })

    app.patch(
      '/api/projects/:projectId/alert-channels/:channelId',
      opts,
      async (request, reply) => {
        const p = parseParams(channelParams, request.params, reply, NOT_FOUND)
        if (!p) return reply
        const data = parseBody(patchBody, request.body, reply)
        if (!data) return reply
        const userId = request.user!.id

        let secret: string | undefined
        if (data.webhookUrl !== undefined) {
          const existing = await store.getAlertChannel(userId, p.projectId, p.channelId)
          if (!existing) return reply.code(404).send({ error: NOT_FOUND })
          if (existing.kind !== 'discord') {
            return sendInvalid(reply, [
              { path: 'webhookUrl', message: 'Champ non autorisé pour ce type de canal.' },
            ])
          }
          if (!isDiscordWebhookUrl(data.webhookUrl)) return sendInvalid(reply, INVALID_WEBHOOK)
          // Re-sealed under the same channel id (it is bound into the AAD).
          secret = sealAlertSecret(box, data.webhookUrl, existing.id, userId)
        }
        const channel = await store.updateAlertChannel(userId, p.projectId, p.channelId, {
          ...(data.label !== undefined ? { label: data.label } : {}),
          ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
          ...(secret !== undefined ? { secret } : {}),
        })
        if (!channel) return reply.code(404).send({ error: NOT_FOUND })
        const verified =
          channel.kind === 'email' ? await store.getVerifiedAccountEmail(userId) : null
        return { channel: present(channel, verified) }
      },
    )

    app.delete(
      '/api/projects/:projectId/alert-channels/:channelId',
      opts,
      async (request, reply) => {
        const p = parseParams(channelParams, request.params, reply, NOT_FOUND)
        if (!p) return reply
        const deleted = await store.deleteAlertChannel(request.user!.id, p.projectId, p.channelId)
        return deleted ? reply.code(204).send() : reply.code(404).send({ error: NOT_FOUND })
      },
    )

    app.post(
      '/api/projects/:projectId/alert-channels/:channelId/test',
      opts,
      async (request, reply) => {
        const p = parseParams(channelParams, request.params, reply, NOT_FOUND)
        if (!p) return reply
        const outcome = await alerts.sendTest(request.user!.id, p.projectId, p.channelId)
        switch (outcome) {
          case 'sent':
            return { ok: true }
          case 'failed':
            return reply
              .code(502)
              .send({ error: "Échec de l'envoi. Vérifie la configuration du canal." })
          case 'email_disabled':
            return reply.code(400).send({ error: EMAIL_DISABLED })
          case 'email_unverified':
            return reply.code(400).send({ error: EMAIL_UNVERIFIED })
          case 'rate_limited':
            return reply
              .code(429)
              .send({ error: 'Patiente quelques secondes avant un nouveau test.' })
          default:
            return reply.code(404).send({ error: NOT_FOUND })
        }
      },
    )

    app.get('/api/projects/:projectId/incidents', opts, async (request, reply) => {
      const p = parseParams(projectParams, request.params, reply, PROJECT_NOT_FOUND)
      if (!p) return reply
      const q = parseBody(incidentsQuery, request.query, reply)
      if (!q) return reply
      const rows = await store.listIncidents(request.user!.id, p.projectId, q)
      if (!rows) return reply.code(404).send({ error: PROJECT_NOT_FOUND })
      return {
        incidents: rows.map((i) => ({
          id: i.id,
          connectionId: i.connectionId,
          severity: i.severity,
          summary: i.summary,
          openedAt: i.openedAt,
          resolvedAt: i.resolvedAt,
        })),
        nextBefore: rows.length === q.limit ? encodeCursor(rows[rows.length - 1]!) : null,
      }
    })
  }
