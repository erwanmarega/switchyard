import type { Logger } from '@switchyard/plugin-sdk'
import type { SecretBox } from '../crypto/secrets.js'
import type { IntegrationRegistry } from '../integrations/registry.js'
import type {
  DeliverableAlertChannel,
  IncidentSeverity,
  NewCheckResult,
  Store,
} from '../store/types.js'
import { createChannelLimiter, type AlertMessage, type Notifier } from './notify.js'
import { openAlertSecret } from './secrets.js'

const MAX_SUMMARY = 2000
const TEST_COOLDOWN_MS = 30_000

const EMAIL_CAP_PER_HOUR = 50
const HOUR_MS = 3_600_000

export type SendTestOutcome =
  'sent' | 'failed' | 'not_found' | 'email_disabled' | 'email_unverified' | 'rate_limited'

export interface AlertService {
  /** Never throws. */
  onResults(
    userId: string,
    projectId: string,
    connectionId: string,
    results: ReadonlyArray<Pick<NewCheckResult, 'checkId' | 'status' | 'message'>>,
    signal?: AbortSignal,
  ): Promise<void>
  sendTest(
    userId: string,
    projectId: string,
    channelId: string,
    signal?: AbortSignal,
  ): Promise<SendTestOutcome>
}

export interface AlertServiceOptions {
  store: Store
  registry: IntegrationRegistry
  box: SecretBox
  notifier: Notifier
  limiter: { take(channelId: string): boolean }
  logger: Logger
  now?: () => Date
}

const errName = (err: unknown) => (err instanceof Error ? err.name : 'NonError')

export function createAlertService(options: AlertServiceOptions): AlertService {
  const { store, registry, box, notifier, limiter, logger, now = () => new Date() } = options
  const testLimiter = createChannelLimiter({
    max: 1,
    windowMs: TEST_COOLDOWN_MS,
    now: () => now().getTime(),
  })

  // Per-user cap on emails, across all channels.
  const emailLimiter = createChannelLimiter({
    max: EMAIL_CAP_PER_HOUR,
    windowMs: HOUR_MS,
    now: () => now().getTime(),
  })

  /** Sends one message. Returns false on any failure; logs only channel id, kind and error name. */
  async function deliver(
    userId: string,
    projectId: string,
    channel: DeliverableAlertChannel,
    message: AlertMessage,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const ids = { channelId: channel.id, kind: channel.kind }
    let ok = false
    const record = async (outcome: boolean): Promise<boolean> => {
      try {
        await store.recordAlertDelivery(userId, projectId, channel.id, outcome, now().toISOString())
      } catch (err) {
        logger.error('recording alert delivery failed', { ...ids, error: errName(err) })
      }
      return outcome
    }
    try {
      if (channel.kind === 'discord') {
        if (channel.secret === null) throw new Error('MissingSecret')
        const url = openAlertSecret(box, channel.secret, channel.id, userId)
        await notifier.sendDiscord(url, message, signal)
      } else {
        // The recipient is the confirmed account address, resolved now (never stored).
        const to = await store.getVerifiedAccountEmail(userId)
        if (!to) {
          logger.warn('alert email skipped: unverified', ids)
        } else if (!emailLimiter.take(userId)) {
          logger.warn('alert email skipped: per-user cap reached', ids)
        } else {
          await notifier.sendEmail(to, message, signal)
          ok = true
        }
        return await record(ok)
      }
      ok = true
    } catch (err) {
      logger.warn('alert delivery failed', { ...ids, error: errName(err) })
    }
    return await record(ok)
  }

  async function onResultsUnsafe(
    userId: string,
    projectId: string,
    connectionId: string,
    results: ReadonlyArray<Pick<NewCheckResult, 'checkId' | 'status' | 'message'>>,
    signal?: AbortSignal,
  ): Promise<void> {
    const known = results.filter((r) => r.status !== 'unknown')
    if (known.length === 0) return
    const worst: 'ok' | IncidentSeverity = known.some((r) => r.status === 'error')
      ? 'error'
      : known.some((r) => r.status === 'warning')
        ? 'warning'
        : 'ok'
    const summary = known
      .filter((r) => r.status === worst)
      .map((r) => r.message)
      .join(' ; ')
      .slice(0, MAX_SUMMARY)
    const at = now().toISOString()
    const transition = await store.applyConnectionStatus(
      userId,
      projectId,
      connectionId,
      worst,
      at,
      summary,
    )
    if (
      !transition ||
      (transition.kind !== 'opened' &&
        transition.kind !== 'escalated' &&
        transition.kind !== 'resolved')
    ) {
      return
    }
    if (signal?.aborted) return

    const [project, connection] = await Promise.all([
      store.getProject(userId, projectId),
      store.getConnection(userId, projectId, connectionId),
    ])
    if (!project || !connection) return
    const integration = registry.get(connection.integrationId)
    const titles = new Map((integration?.checks ?? []).map((c) => [c.id, c.title]))
    const message: AlertMessage = {
      kind: transition.kind,
      severity: transition.kind === 'resolved' ? 'ok' : transition.incident.severity,
      projectId,
      projectName: project.name,
      connectionLabel: connection.label,
      integrationName: integration?.name ?? connection.integrationId,
      checks: results.map((r) => ({
        title: titles.get(r.checkId) ?? r.checkId,
        status: r.status,
        message: r.message,
      })),
      at,
    }

    const channels = await store.listDeliverableAlertChannels(userId, projectId)
    await Promise.allSettled(
      channels.map(async (channel) => {
        if (channel.kind === 'email' && !notifier.emailEnabled) {
          logger.info('email alerts disabled, skipping channel', { channelId: channel.id })
          return
        }
        if (!limiter.take(transition.kind === 'resolved' ? `${channel.id}:resolved` : channel.id)) {
          logger.warn('alert rate-limited', { channelId: channel.id })
          return
        }
        await deliver(userId, projectId, channel, message, signal)
      }),
    )
  }

  return {
    async onResults(userId, projectId, connectionId, results, signal) {
      try {
        await onResultsUnsafe(userId, projectId, connectionId, results, signal)
      } catch (err) {
        logger.error('alert processing failed', { connectionId, error: errName(err) })
      }
    },

    async sendTest(userId, projectId, channelId, signal) {
      const channel = await store.getDeliverableAlertChannel(userId, projectId, channelId)
      if (!channel) return 'not_found'
      if (channel.kind === 'email' && !notifier.emailEnabled) return 'email_disabled'
      if (channel.kind === 'email' && !(await store.getVerifiedAccountEmail(userId))) {
        return 'email_unverified'
      }
      if (!testLimiter.take(channel.id)) return 'rate_limited'
      const project = await store.getProject(userId, projectId)
      if (!project) return 'not_found'
      const message: AlertMessage = {
        kind: 'test',
        severity: 'ok',
        projectId,
        projectName: project.name,
        connectionLabel: '',
        integrationName: '',
        checks: [],
        at: now().toISOString(),
      }
      return (await deliver(userId, projectId, channel, message, signal)) ? 'sent' : 'failed'
    },
  }
}
