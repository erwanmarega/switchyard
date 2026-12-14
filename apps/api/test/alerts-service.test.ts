import type { Logger } from '@switchyard/plugin-sdk'
import { describe, expect, it } from 'vitest'
import { createChannelLimiter, type AlertMessage, type Notifier } from '../src/alerts/notify.js'
import { alertChannelAad, sealAlertSecret } from '../src/alerts/secrets.js'
import { createAlertService } from '../src/alerts/service.js'
import { createSecretBox } from '../src/crypto/secrets.js'
import { IntegrationRegistry } from '../src/integrations/registry.js'
import type { NewCheckResult } from '../src/store/types.js'
import { testConfig } from './helpers.js'
import { createMemoryStore } from './support/memory-store.js'
import { fakeIntegration } from './support/routes.js'

const box = createSecretBox(testConfig().SWITCHYARD_ENCRYPTION_KEY)
const USER = '11111111-1111-4111-8111-111111111111'
const WEBHOOK = 'https://discord.com/api/webhooks/123456789/SECRET_token-abc'
const EMAIL = 'alice.private@example.com'
const T0 = new Date('2026-05-05T10:00:00.000Z')

const result = (
  checkId: string,
  status: NewCheckResult['status'],
  message = `${checkId} ${status}`,
): NewCheckResult => ({ checkId, status, message, details: null, checkedAt: T0.toISOString() })

function setup(opts: { emailEnabled?: boolean; limiterMax?: number } = {}) {
  const store = createMemoryStore({ verifiedEmails: { [USER]: EMAIL } })
  const registry = new IntegrationRegistry()
  registry.register({
    ...fakeIntegration,
    checks: [
      { id: 'a', title: 'Check A', run: async () => ({ checkId: 'a', status: 'ok', message: '' }) },
    ],
  } as never)
  const calls: Array<{ type: 'discord' | 'email'; target: string; message: AlertMessage }> = []
  const failures = { discord: false, email: false }
  const notifier: Notifier = {
    emailEnabled: opts.emailEnabled ?? true,
    async sendDiscord(url, message) {
      calls.push({ type: 'discord', target: url, message })
      if (failures.discord) throw new Error(`boom ${url}`)
    },
    async sendEmail(to, message) {
      calls.push({ type: 'email', target: to, message })
      if (failures.email) throw new Error(`boom ${to}`)
    },
  }
  const logs: string[] = []
  const rec =
    (level: string) =>
    (message: string, meta?: Record<string, unknown>): void => {
      logs.push(JSON.stringify({ level, message, meta }))
    }
  const logger: Logger = {
    debug: rec('debug'),
    info: rec('info'),
    warn: rec('warn'),
    error: rec('error'),
  }
  let clock = T0.getTime()
  const taken: string[] = []
  const inner = createChannelLimiter({
    max: opts.limiterMax ?? 20,
    windowMs: 3_600_000,
    now: () => clock,
  })
  const channelLimiter = {
    take(key: string) {
      taken.push(key)
      return inner.take(key)
    },
  }
  const service = createAlertService({
    store,
    registry,
    box,
    notifier,
    limiter: channelLimiter,
    logger,
    now: () => new Date(clock),
  })
  return {
    store,
    service,
    calls,
    taken,
    logs,
    failures,
    advance: (ms: number) => (clock += ms),
    async seed() {
      const project = await store.createProject(USER, 'My project')
      const connId = crypto.randomUUID()
      await store.createConnection(USER, project.id, {
        id: connId,
        integrationId: 'fake',
        label: 'Prod',
        config: {},
        secrets: null,
      })
      const discordId = crypto.randomUUID()
      await store.createAlertChannel(USER, project.id, {
        id: discordId,
        kind: 'discord',
        label: 'D',
        config: {},
        secret: sealAlertSecret(box, WEBHOOK, discordId, USER),
        enabled: true,
      })
      const emailId = crypto.randomUUID()
      await store.createAlertChannel(USER, project.id, {
        id: emailId,
        kind: 'email',
        label: 'E',
        config: {},
        secret: null,
        enabled: true,
      })
      return { projectId: project.id, connId, discordId, emailId }
    },
  }
}

describe('alert service: onResults', () => {
  it('notifies every channel when an incident opens, with a full message', async () => {
    const s = setup()
    const { projectId, connId } = await s.seed()
    await s.service.onResults(USER, projectId, connId, [
      result('a', 'error', 'down'),
      result('b', 'warning', 'slow'),
      result('c', 'ok'),
    ])
    expect(s.calls.map((c) => c.type).sort()).toEqual(['discord', 'email'])
    const m = s.calls[0]!.message
    expect(m).toMatchObject({
      kind: 'opened',
      severity: 'error',
      projectId,
      projectName: 'My project',
      connectionLabel: 'Prod',
      integrationName: 'Fake',
      at: T0.toISOString(),
    })
    expect(m.checks).toEqual([
      { title: 'Check A', status: 'error', message: 'down' },
      { title: 'b', status: 'warning', message: 'slow' },
      { title: 'c', status: 'ok', message: 'c ok' },
    ])
    expect(s.calls.find((c) => c.type === 'discord')!.target).toBe(WEBHOOK)
    expect(s.calls.find((c) => c.type === 'email')!.target).toBe(EMAIL)
  })

  it('notifies on escalation and on resolution (severity ok), not on downgrade or no change', async () => {
    const s = setup()
    const { projectId, connId } = await s.seed()
    const run = async (...r: NewCheckResult[]) => {
      s.calls.length = 0
      await s.service.onResults(USER, projectId, connId, r)
      return s.calls.map((c) => c.message)
    }
    expect((await run(result('a', 'warning')))[0]).toMatchObject({
      kind: 'opened',
      severity: 'warning',
    })
    expect(await run(result('a', 'warning'))).toEqual([]) // null transition
    expect((await run(result('a', 'error')))[0]).toMatchObject({
      kind: 'escalated',
      severity: 'error',
    })
    expect(await run(result('a', 'warning'))).toEqual([]) // downgraded
    expect((await run(result('a', 'ok')))[0]).toMatchObject({ kind: 'resolved', severity: 'ok' })
    expect(await run(result('a', 'ok'))).toEqual([])
  })

  it('ignores unknown results and does not touch the incident state', async () => {
    const s = setup()
    const { projectId, connId } = await s.seed()
    await s.service.onResults(USER, projectId, connId, [result('a', 'unknown')])
    expect(s.calls).toEqual([])
    expect(await s.store.listOpenIncidents(USER, projectId)).toEqual([])
    // Unknown results do not count towards the worst status.
    await s.service.onResults(USER, projectId, connId, [
      result('a', 'unknown'),
      result('b', 'warning'),
    ])
    expect(s.calls[0]!.message.severity).toBe('warning')
  })

  it('builds the summary from the worst-status messages, truncated to 2000', async () => {
    const s = setup()
    const { projectId, connId } = await s.seed()
    await s.service.onResults(USER, projectId, connId, [
      result('a', 'error', 'one'),
      result('b', 'warning', 'ignored'),
      result('c', 'error', 'two'),
    ])
    expect((await s.store.listOpenIncidents(USER, projectId))![0]!.summary).toBe('one ; two')

    const s2 = setup()
    const seeded = await s2.seed()
    await s2.service.onResults(USER, seeded.projectId, seeded.connId, [
      result('a', 'error', 'x'.repeat(5000)),
    ])
    expect((await s2.store.listOpenIncidents(USER, seeded.projectId))![0]!.summary).toHaveLength(
      2000,
    )
  })

  it('skips a channel whose limiter is exhausted and logs the channel id only', async () => {
    const s = setup({ limiterMax: 1 })
    const { projectId, connId, discordId } = await s.seed()
    await s.service.onResults(USER, projectId, connId, [result('a', 'warning')])
    s.calls.length = 0
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')]) // escalated
    expect(s.calls).toEqual([])
    expect(s.logs.some((l) => l.includes('alert rate-limited') && l.includes(discordId))).toBe(true)
  })

  it('seals the Discord URL with an AAD bound to channel and user', async () => {
    const s = setup()
    const { projectId, discordId } = await s.seed()
    const [channel] = (await s.store.listDeliverableAlertChannels(USER, projectId)).filter(
      (c) => c.id === discordId,
    )
    expect(channel!.secret).not.toContain('discord.com')
    expect(box.open(channel!.secret!, alertChannelAad(discordId, USER))).toBe(WEBHOOK)
    expect(() => box.open(channel!.secret!, alertChannelAad(discordId, 'other-user'))).toThrow()
    expect(() => box.open(channel!.secret!, alertChannelAad('other-channel', USER))).toThrow()
  })

  it('records a failed delivery when the secret cannot be opened (wrong AAD)', async () => {
    const s = setup()
    const { projectId, connId, discordId } = await s.seed()
    await s.store.updateAlertChannel(USER, projectId, discordId, {
      secret: sealAlertSecret(box, WEBHOOK, 'another-channel', USER),
    })
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    expect(s.calls.map((c) => c.type)).toEqual(['email'])
    const ch = await s.store.getAlertChannel(USER, projectId, discordId)
    expect(ch).toMatchObject({ lastDeliveryOk: false, lastDeliveryAt: T0.toISOString() })
  })

  it('skips email channels when email is disabled, without recording a delivery', async () => {
    const s = setup({ emailEnabled: false })
    const { projectId, connId, emailId } = await s.seed()
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    expect(s.calls.map((c) => c.type)).toEqual(['discord'])
    expect((await s.store.getAlertChannel(USER, projectId, emailId))!.lastDeliveryOk).toBeNull()
  })

  it('records successes and failures, never throws, and never logs secrets', async () => {
    const s = setup()
    const { projectId, connId, discordId, emailId } = await s.seed()
    s.failures.discord = true
    await expect(
      s.service.onResults(USER, projectId, connId, [result('a', 'error')]),
    ).resolves.toBeUndefined()
    expect((await s.store.getAlertChannel(USER, projectId, discordId))!.lastDeliveryOk).toBe(false)
    expect((await s.store.getAlertChannel(USER, projectId, emailId))!.lastDeliveryOk).toBe(true)
    s.failures.email = true
    await s.service.onResults(USER, projectId, connId, [result('a', 'ok')])
    expect((await s.store.getAlertChannel(USER, projectId, emailId))!.lastDeliveryOk).toBe(false)
    const logs = s.logs.join('\n')
    expect(logs).toContain('alert delivery failed')
    for (const secret of [WEBHOOK, 'SECRET_token', EMAIL, 'discord.com']) {
      expect(logs).not.toContain(secret)
    }
  })

  it('never throws when the store fails', async () => {
    const s = setup()
    const { projectId, connId } = await s.seed()
    s.store.applyConnectionStatus = async () => {
      throw new Error(`db ${WEBHOOK}`)
    }
    await expect(
      s.service.onResults(USER, projectId, connId, [result('a', 'error')]),
    ).resolves.toBeUndefined()
    const logs = s.logs.join('\n')
    expect(logs).toContain('alert processing failed')
    expect(logs).not.toContain(WEBHOOK)
  })

  it('does not deliver to disabled channels', async () => {
    const s = setup()
    const { projectId, connId, discordId, emailId } = await s.seed()
    await s.store.updateAlertChannel(USER, projectId, discordId, { enabled: false })
    await s.store.updateAlertChannel(USER, projectId, emailId, { enabled: false })
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    expect(s.calls).toEqual([])
  })

  it('does not deliver once the signal is aborted', async () => {
    const s = setup()
    const { projectId, connId } = await s.seed()
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')], AbortSignal.abort())
    expect(s.calls).toEqual([])
  })
})

describe('alert service: email recipient and caps', () => {
  it('does not send email nor log the address when unconfirmed, and records a failure', async () => {
    const s = setup()
    const { projectId, connId, emailId } = await s.seed()
    s.store.setVerifiedEmail(USER, null)
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    expect(s.calls.map((c) => c.type)).toEqual(['discord'])
    expect((await s.store.getAlertChannel(USER, projectId, emailId))!.lastDeliveryOk).toBe(false)
    expect(s.logs.some((l) => l.includes('alert email skipped: unverified'))).toBe(true)
    expect(s.logs.join('\n')).not.toContain(EMAIL)
  })

  it('resolves the recipient at send time (a changed address is used)', async () => {
    const s = setup()
    const { projectId, connId } = await s.seed()
    s.store.setVerifiedEmail(USER, 'new@example.com')
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    expect(s.calls.find((c) => c.type === 'email')!.target).toBe('new@example.com')
  })

  it('caps emails at 50 per hour per user across channels', async () => {
    const s = setup({ limiterMax: 1000 })
    const { projectId, connId, emailId } = await s.seed()
    for (let i = 0; i < 4; i++) {
      const id = crypto.randomUUID()
      await s.store.createAlertChannel(USER, projectId, {
        id,
        kind: 'email',
        label: `E${i}`,
        config: {},
        secret: null,
        enabled: true,
      })
    }
    void emailId
    // 5 email channels: each flap (error then ok) sends 2 messages per channel = 10 emails.
    for (let i = 0; i < 7; i++) {
      await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
      await s.service.onResults(USER, projectId, connId, [result('a', 'ok')])
    }
    expect(s.calls.filter((c) => c.type === 'email')).toHaveLength(50)
    expect(s.logs.some((l) => l.includes('per-user cap'))).toBe(true)
    s.advance(3_600_001)
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    expect(s.calls.filter((c) => c.type === 'email')).toHaveLength(55)
  })

  it('gives resolved messages their own per-channel budget', async () => {
    const s = setup({ limiterMax: 1 })
    const { projectId, connId, discordId } = await s.seed()
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    await s.service.onResults(USER, projectId, connId, [result('a', 'ok')])
    const discordCalls = s.calls.filter((c) => c.type === 'discord')
    expect(discordCalls.map((c) => c.message.kind)).toEqual(['opened', 'resolved'])
    expect(s.taken).toContain(`${discordId}:resolved`)
    // A second incident within the hour is rate limited for both kinds.
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    await s.service.onResults(USER, projectId, connId, [result('a', 'ok')])
    expect(s.calls.filter((c) => c.type === 'discord')).toHaveLength(2)
  })
})

describe('alert service: sendTest', () => {
  it('sends a test message and records the delivery', async () => {
    const s = setup()
    const { projectId, discordId, emailId } = await s.seed()
    expect(await s.service.sendTest(USER, projectId, discordId)).toBe('sent')
    expect(await s.service.sendTest(USER, projectId, emailId)).toBe('sent')
    expect(s.calls[0]!.message).toEqual({
      kind: 'test',
      severity: 'ok',
      projectId,
      projectName: 'My project',
      connectionLabel: '',
      integrationName: '',
      checks: [],
      at: T0.toISOString(),
    })
    expect((await s.store.getAlertChannel(USER, projectId, discordId))!.lastDeliveryOk).toBe(true)
  })

  it('works on a disabled channel', async () => {
    const s = setup()
    const { projectId, discordId } = await s.seed()
    await s.store.updateAlertChannel(USER, projectId, discordId, { enabled: false })
    expect(await s.service.sendTest(USER, projectId, discordId)).toBe('sent')
  })

  it('returns failed and records it when delivery fails', async () => {
    const s = setup()
    const { projectId, discordId } = await s.seed()
    s.failures.discord = true
    expect(await s.service.sendTest(USER, projectId, discordId)).toBe('failed')
    expect((await s.store.getAlertChannel(USER, projectId, discordId))!.lastDeliveryOk).toBe(false)
  })

  it('returns not_found for unknown channels, other users and other projects', async () => {
    const s = setup()
    const { projectId, discordId } = await s.seed()
    expect(await s.service.sendTest(USER, projectId, crypto.randomUUID())).toBe('not_found')
    expect(await s.service.sendTest('someone-else', projectId, discordId)).toBe('not_found')
    expect(await s.service.sendTest(USER, crypto.randomUUID(), discordId)).toBe('not_found')
    expect(s.calls).toEqual([])
  })

  it('returns email_disabled for an email channel without a mailer', async () => {
    const s = setup({ emailEnabled: false })
    const { projectId, emailId } = await s.seed()
    expect(await s.service.sendTest(USER, projectId, emailId)).toBe('email_disabled')
  })

  it('returns email_unverified for an email channel when the account email is unconfirmed', async () => {
    const s = setup()
    const { projectId, emailId } = await s.seed()
    s.store.setVerifiedEmail(USER, null)
    expect(await s.service.sendTest(USER, projectId, emailId)).toBe('email_unverified')
    expect(s.calls).toEqual([])
  })

  it('allows one test per channel every 30 seconds', async () => {
    const s = setup()
    const { projectId, discordId, emailId } = await s.seed()
    expect(await s.service.sendTest(USER, projectId, discordId)).toBe('sent')
    expect(await s.service.sendTest(USER, projectId, discordId)).toBe('rate_limited')
    // Another channel has its own cooldown.
    expect(await s.service.sendTest(USER, projectId, emailId)).toBe('sent')
    s.advance(29_999)
    expect(await s.service.sendTest(USER, projectId, discordId)).toBe('rate_limited')
    s.advance(1)
    expect(await s.service.sendTest(USER, projectId, discordId)).toBe('sent')
  })

  it('does not consume the alert limiter', async () => {
    const s = setup({ limiterMax: 1 })
    const { projectId, connId, discordId } = await s.seed()
    await s.service.sendTest(USER, projectId, discordId)
    await s.service.onResults(USER, projectId, connId, [result('a', 'error')])
    expect(s.calls.filter((c) => c.message.kind === 'opened')).toHaveLength(2)
  })
})
