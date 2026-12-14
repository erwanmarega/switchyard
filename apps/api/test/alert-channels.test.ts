import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AlertMessage, Notifier } from '../src/alerts/notify.js'
import { alertChannelAad } from '../src/alerts/secrets.js'
import { LIMITS } from '../src/store/types.js'
import { USER_ID, makeSigner, type Signer } from './helpers.js'
import { bearer, routesApp, uid } from './support/routes.js'

const OTHER_ID = uid()
const WEBHOOK = 'https://discord.com/api/webhooks/123456789/SECRET_token-abc'
const ACCOUNT_EMAIL = 'alice@example.com'

let signer: Signer
let ctx: ReturnType<typeof routesApp>
let app: FastifyInstance
let a: { authorization: string }
let b: { authorization: string }
const sent: Array<{ type: 'discord' | 'email'; target: string; message: AlertMessage }> = []
let failDiscord = false
let emailEnabled = true

const notifier: Notifier = {
  get emailEnabled() {
    return emailEnabled
  },
  async sendDiscord(url, message) {
    sent.push({ type: 'discord', target: url, message })
    if (failDiscord) throw new Error('boom')
  },
  async sendEmail(to, message) {
    sent.push({ type: 'email', target: to, message })
  },
}

beforeAll(async () => {
  signer = await makeSigner()
  ctx = routesApp(signer, { notifier })
  app = ctx.app
  a = await bearer(signer, USER_ID)
  b = await bearer(signer, OTHER_ID)
  ctx.store.setVerifiedEmail(USER_ID, ACCOUNT_EMAIL)
})
afterAll(() => app.close())

const newProject = async (headers = a) =>
  (
    await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: 'P' } })
  ).json().project.id as string

const base = (projectId: string) => `/api/projects/${projectId}/alert-channels`
const create = (projectId: string, payload: unknown, headers = a) =>
  app.inject({ method: 'POST', url: base(projectId), headers, payload: payload as object })
const discord = (extra: Record<string, unknown> = {}) => ({
  kind: 'discord',
  label: 'Ops',
  webhookUrl: WEBHOOK,
  ...extra,
})

describe('alert channels: authentication', () => {
  const p = uid()
  const c = uid()
  it.each([
    ['GET', base(p)],
    ['POST', base(p)],
    ['PATCH', `${base(p)}/${c}`],
    ['DELETE', `${base(p)}/${c}`],
    ['POST', `${base(p)}/${c}/test`],
    ['GET', `/api/projects/${p}/incidents`],
  ])('%s %s returns 401 without a token', async (method, url) => {
    const res = await app.inject({ method: method as 'GET', url, payload: { label: 'x' } })
    expect(res.statusCode).toBe(401)
  })
})

describe('alert channels: create and list', () => {
  it('creates a Discord channel, never exposing the URL or the ciphertext', async () => {
    const projectId = await newProject()
    const res = await create(projectId, discord())
    expect(res.statusCode).toBe(201)
    const { channel } = res.json()
    expect(channel).toEqual({
      id: expect.any(String),
      projectId,
      kind: 'discord',
      label: 'Ops',
      enabled: true,
      destination: 'Webhook Discord',
      lastDeliveryAt: null,
      lastDeliveryOk: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    })
    const stored = await ctx.store.getDeliverableAlertChannel(USER_ID, projectId, channel.id)
    expect(stored!.secret).toBeTruthy()
    expect(ctx.box.open(stored!.secret!, alertChannelAad(channel.id, USER_ID))).toBe(WEBHOOK)

    const list = await app.inject({ method: 'GET', url: base(projectId), headers: a })
    for (const raw of [res.body, list.body]) {
      expect(raw).not.toContain(WEBHOOK)
      expect(raw).not.toContain('SECRET_token')
      expect(raw).not.toContain(stored!.secret!)
    }
    expect(list.json()).toEqual({
      channels: [channel],
      emailAvailable: true,
      accountEmail: ACCOUNT_EMAIL,
      emailVerified: true,
    })
  })

  it('creates an email channel showing the confirmed address, storing no recipient', async () => {
    const projectId = await newProject()
    const res = await create(projectId, { kind: 'email', label: 'Me' })
    expect(res.statusCode).toBe(201)
    expect(res.json().channel).toMatchObject({
      kind: 'email',
      destination: ACCOUNT_EMAIL,
      enabled: true,
    })
    const stored = await ctx.store.getAlertChannel(USER_ID, projectId, res.json().channel.id)
    expect(stored!.config).toEqual({})
  })

  it('ignores the JWT email claim: unconfirmed accounts cannot create email channels', async () => {
    const projectId = await newProject()
    ctx.store.setVerifiedEmail(USER_ID, null)
    try {
      const res = await create(projectId, { kind: 'email', label: 'Me' })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toEqual({
        error: 'Confirme ton adresse email pour recevoir des alertes par email.',
      })
      const list = (await app.inject({ method: 'GET', url: base(projectId), headers: a })).json()
      expect(list).toMatchObject({ accountEmail: '', emailVerified: false })
    } finally {
      ctx.store.setVerifiedEmail(USER_ID, ACCOUNT_EMAIL)
    }
  })

  it('shows a placeholder destination for email channels when the address is unconfirmed', async () => {
    const projectId = await newProject()
    await create(projectId, { kind: 'email', label: 'Me' })
    ctx.store.setVerifiedEmail(USER_ID, null)
    try {
      const list = (await app.inject({ method: 'GET', url: base(projectId), headers: a })).json()
      expect(list.channels[0].destination).toBe('Adresse email non confirmée')
      expect(JSON.stringify(list)).not.toContain(ACCOUNT_EMAIL)
    } finally {
      ctx.store.setVerifiedEmail(USER_ID, ACCOUNT_EMAIL)
    }
  })

  it('rejects an email recipient supplied by the client', async () => {
    const projectId = await newProject()
    const res = await create(projectId, { kind: 'email', label: 'Me', to: 'evil@example.com' })
    expect(res.statusCode).toBe(400)
    expect(res.json().issues).toEqual([{ path: 'to', message: 'Champ non autorisé.' }])
  })

  it.each([
    'https://evil.example/api/webhooks/123/abc',
    'https://discord.com.evil.example/api/webhooks/123/abc',
    'https://discord.com@evil.example/api/webhooks/123/abc',
    'http://discord.com/api/webhooks/123/abc',
    'https://discord.com/api/webhooks/123/abc?x=1',
    'https://discord.com/api/webhooks/123',
    'not a url',
    '',
  ])('rejects the invalid webhook %j without echoing it', async (url) => {
    const projectId = await newProject()
    const res = await create(projectId, discord({ webhookUrl: url }))
    expect(res.statusCode).toBe(400)
    expect(res.json().issues).toEqual([
      { path: 'webhookUrl', message: 'URL de webhook Discord invalide.' },
    ])
    if (url) expect(res.body).not.toContain(url)
  })

  it('rejects extra fields, unknown kinds, missing webhook and bad labels', async () => {
    const projectId = await newProject()
    for (const payload of [
      discord({ enabled: false }),
      { kind: 'slack', label: 'x' },
      { kind: 'discord', label: 'x' },
      { kind: 'email', label: 'x', webhookUrl: WEBHOOK },
      discord({ label: '   ' }),
      discord({ label: 'x'.repeat(101) }),
      {},
    ]) {
      expect((await create(projectId, payload)).statusCode).toBe(400)
    }
  })

  it('refuses email channels when email is disabled', async () => {
    const projectId = await newProject()
    emailEnabled = false
    try {
      const res = await create(projectId, { kind: 'email', label: 'Me' })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toEqual({ error: "L'envoi d'emails n'est pas configuré sur ce serveur." })
      const list = await app.inject({ method: 'GET', url: base(projectId), headers: a })
      expect(list.json().emailAvailable).toBe(false)
    } finally {
      emailEnabled = true
    }
  })

  it('returns 409 past the per-project quota', async () => {
    const projectId = await newProject()
    for (let i = 0; i < LIMITS.alertChannelsPerProject; i++) {
      expect((await create(projectId, discord())).statusCode).toBe(201)
    }
    expect((await create(projectId, discord())).statusCode).toBe(409)
  })

  it('returns 404 for a missing project, another user project and a malformed id', async () => {
    const mine = await newProject()
    expect((await create(uid(), discord())).statusCode).toBe(404)
    expect((await create(mine, discord(), b)).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: base(mine), headers: b })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: base('nope'), headers: a })).statusCode).toBe(
      404,
    )
  })
})

describe('alert channels: update and delete', () => {
  it('updates label, enabled, and re-seals a new webhook under the same id', async () => {
    const projectId = await newProject()
    const { channel } = (await create(projectId, discord())).json()
    const url = `${base(projectId)}/${channel.id}`
    const next = 'https://discord.com/api/webhooks/987654321/NEW_token_xyz'

    const res = await app.inject({
      method: 'PATCH',
      url,
      headers: a,
      payload: { label: 'Renamed', enabled: false, webhookUrl: next },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().channel).toMatchObject({ id: channel.id, label: 'Renamed', enabled: false })
    expect(res.body).not.toContain('NEW_token')
    const stored = await ctx.store.getDeliverableAlertChannel(USER_ID, projectId, channel.id)
    expect(ctx.box.open(stored!.secret!, alertChannelAad(channel.id, USER_ID))).toBe(next)
  })

  it('validates the patch body', async () => {
    const projectId = await newProject()
    const { channel } = (await create(projectId, discord())).json()
    const url = `${base(projectId)}/${channel.id}`
    for (const payload of [
      {},
      { kind: 'email' },
      { label: '' },
      { enabled: 'yes' },
      { webhookUrl: 'https://evil.example/api/webhooks/1/a' },
    ]) {
      const res = await app.inject({ method: 'PATCH', url, headers: a, payload })
      expect(res.statusCode).toBe(400)
    }
    const stored = await ctx.store.getDeliverableAlertChannel(USER_ID, projectId, channel.id)
    expect(ctx.box.open(stored!.secret!, alertChannelAad(channel.id, USER_ID))).toBe(WEBHOOK)
  })

  it('rejects webhookUrl on an email channel', async () => {
    const projectId = await newProject()
    const { channel } = (await create(projectId, { kind: 'email', label: 'Me' })).json()
    const res = await app.inject({
      method: 'PATCH',
      url: `${base(projectId)}/${channel.id}`,
      headers: a,
      payload: { webhookUrl: WEBHOOK },
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).not.toContain(WEBHOOK)
  })

  it('is invisible to other users and unknown ids (404)', async () => {
    const projectId = await newProject()
    const { channel } = (await create(projectId, discord())).json()
    const url = `${base(projectId)}/${channel.id}`
    expect(
      (await app.inject({ method: 'PATCH', url, headers: b, payload: { label: 'x' } })).statusCode,
    ).toBe(404)
    expect((await app.inject({ method: 'DELETE', url, headers: b })).statusCode).toBe(404)
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `${base(projectId)}/${uid()}`,
          headers: a,
          payload: { label: 'x' },
        })
      ).statusCode,
    ).toBe(404)
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `${base(projectId)}/${uid()}`,
          headers: a,
          payload: { webhookUrl: WEBHOOK },
        })
      ).statusCode,
    ).toBe(404)
    expect(
      (await app.inject({ method: 'GET', url: base(projectId), headers: a })).json().channels,
    ).toHaveLength(1)
  })

  it('deletes a channel (204), then 404', async () => {
    const projectId = await newProject()
    const { channel } = (await create(projectId, discord())).json()
    const url = `${base(projectId)}/${channel.id}`
    expect((await app.inject({ method: 'DELETE', url, headers: a })).statusCode).toBe(204)
    expect((await app.inject({ method: 'DELETE', url, headers: a })).statusCode).toBe(404)
  })
})

describe('alert channels: test endpoint', () => {
  it('maps the service outcomes to HTTP statuses', async () => {
    const projectId = await newProject()
    const d = (await create(projectId, discord())).json().channel
    const e = (await create(projectId, { kind: 'email', label: 'Me' })).json().channel
    const test = (id: string, headers = a) =>
      app.inject({ method: 'POST', url: `${base(projectId)}/${id}/test`, headers })

    sent.length = 0
    const ok = await test(d.id)
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toEqual({ ok: true })
    expect(sent[0]).toMatchObject({ type: 'discord', target: WEBHOOK })
    expect(sent[0]!.message.kind).toBe('test')

    const limited = await test(d.id)
    expect(limited.statusCode).toBe(429)
    expect(limited.json()).toEqual({ error: 'Patiente quelques secondes avant un nouveau test.' })

    emailEnabled = false
    try {
      expect((await test(e.id)).statusCode).toBe(400)
    } finally {
      emailEnabled = true
    }

    expect((await test(e.id)).statusCode).toBe(200)
    expect(sent.at(-1)).toMatchObject({ type: 'email', target: ACCOUNT_EMAIL })

    ctx.store.setVerifiedEmail(USER_ID, null)
    try {
      const unverified = await test(e.id)
      expect(unverified.statusCode).toBe(400)
      expect(unverified.json()).toEqual({
        error: 'Confirme ton adresse email pour recevoir des alertes par email.',
      })
    } finally {
      ctx.store.setVerifiedEmail(USER_ID, ACCOUNT_EMAIL)
    }

    expect((await test(uid())).statusCode).toBe(404)
    expect((await test(d.id, b)).statusCode).toBe(404)
  })

  it('returns 502 with a generic message when delivery fails', async () => {
    const projectId = await newProject()
    const d = (await create(projectId, discord())).json().channel
    failDiscord = true
    try {
      const res = await app.inject({
        method: 'POST',
        url: `${base(projectId)}/${d.id}/test`,
        headers: a,
      })
      expect(res.statusCode).toBe(502)
      expect(res.json()).toEqual({ error: "Échec de l'envoi. Vérifie la configuration du canal." })
      expect(res.body).not.toContain('discord.com')
    } finally {
      failDiscord = false
    }
    const list = await app.inject({ method: 'GET', url: base(projectId), headers: a })
    expect(list.json().channels[0]).toMatchObject({ lastDeliveryOk: false })
  })
})

describe('incidents', () => {
  it('lists open incidents, scoped to the owner', async () => {
    const projectId = await newProject()
    const connection = (
      await app.inject({
        method: 'POST',
        url: `/api/projects/${projectId}/connections`,
        headers: a,
        payload: {
          integrationId: 'fake',
          label: 'Prod',
          credentials: { token: 'tok_x', teamId: 't' },
        },
      })
    ).json().connection
    const url = `/api/projects/${projectId}/incidents`
    expect((await app.inject({ method: 'GET', url, headers: a })).json()).toEqual({
      incidents: [],
      nextBefore: null,
    })

    await ctx.store.applyConnectionStatus(
      USER_ID,
      projectId,
      connection.id,
      'error',
      new Date().toISOString(),
      'down',
    )
    const res = await app.inject({ method: 'GET', url, headers: a })
    expect(res.statusCode).toBe(200)
    expect(res.json().incidents).toEqual([
      expect.objectContaining({
        connectionId: connection.id,
        severity: 'error',
        summary: 'down',
        resolvedAt: null,
      }),
    ])
    expect((await app.inject({ method: 'GET', url, headers: b })).statusCode).toBe(404)
    expect(
      (await app.inject({ method: 'GET', url: `/api/projects/${uid()}/incidents`, headers: a }))
        .statusCode,
    ).toBe(404)
  })
})

describe('incidents: history', () => {
  it('filters, paginates and validates the query', async () => {
    const projectId = await newProject()
    const url = `/api/projects/${projectId}/incidents`
    const mk = async (label: string) =>
      (
        await app.inject({
          method: 'POST',
          url: `/api/projects/${projectId}/connections`,
          headers: a,
          payload: { integrationId: 'fake', label, credentials: { token: 't', teamId: 't' } },
        })
      ).json().connection.id as string
    const ids = [await mk('c0'), await mk('c1'), await mk('c2')]
    for (const [i, id] of ids.entries()) {
      await ctx.store.applyConnectionStatus(
        USER_ID,
        projectId,
        id,
        'warning',
        `2026-12-14T10:0${i}:00.000Z`,
        `s${i}`,
      )
    }
    await ctx.store.applyConnectionStatus(
      USER_ID,
      projectId,
      ids[0]!,
      'ok',
      '2026-12-14T11:00:00.000Z',
      '',
    )
    const get = async (qs: string) => app.inject({ method: 'GET', url: `${url}${qs}`, headers: a })

    const open = (await get('')).json()
    expect(open.incidents.map((i: { summary: string }) => i.summary)).toEqual(['s2', 's1'])
    expect(open.nextBefore).toBeNull()
    expect(Object.keys(open.incidents[0]).sort()).toEqual(
      ['connectionId', 'id', 'openedAt', 'resolvedAt', 'severity', 'summary'].sort(),
    )

    const page1 = (await get('?state=all&limit=2')).json()
    expect(page1.incidents.map((i: { summary: string }) => i.summary)).toEqual(['s2', 's1'])
    expect(page1.nextBefore).toBe(`2026-12-14T10:01:00.000Z_${page1.incidents[1].id}`)
    const page2 = (await get(`?state=all&limit=2&before=${page1.nextBefore}`)).json()
    expect(page2.incidents.map((i: { summary: string }) => i.summary)).toEqual(['s0'])
    expect(page2.incidents[0].resolvedAt).toBe('2026-12-14T11:00:00.000Z')
    expect(page2.nextBefore).toBeNull()

    // Equal opened_at across a page boundary: nothing skipped, nothing duplicated.
    const same = await newProject()
    const sameUrl = `/api/projects/${same}/incidents`
    for (let i = 0; i < 5; i++) {
      const cid = (
        await app.inject({
          method: 'POST',
          url: `/api/projects/${same}/connections`,
          headers: a,
          payload: {
            integrationId: 'fake',
            label: `s${i}`,
            credentials: { token: 't', teamId: 't' },
          },
        })
      ).json().connection.id as string
      await ctx.store.applyConnectionStatus(
        USER_ID,
        same,
        cid,
        'error',
        '2026-12-14T12:00:00.000Z',
        'x',
      )
    }
    const seen: string[] = []
    let before: string | null = null
    for (let n = 0; n < 5; n++) {
      const qs: string = `?state=all&limit=2${before ? `&before=${encodeURIComponent(before)}` : ''}`
      const page = (await app.inject({ method: 'GET', url: sameUrl + qs, headers: a })).json()
      seen.push(...page.incidents.map((i: { id: string }) => i.id))
      before = page.nextBefore
      if (!before) break
    }
    expect(seen).toHaveLength(5)
    expect(new Set(seen).size).toBe(5)
    expect([...seen].sort().reverse()).toEqual(seen)

    for (const qs of [
      '?state=nope',
      '?limit=0',
      '?limit=101',
      '?limit=x',
      '?before=yesterday',
      '?before=2026-12-14T10:01:00.000Z',
      `?before=2026-12-14T10:01:00.000Z_nope`,
      '?x=1',
    ]) {
      const res = await get(qs)
      expect(res.statusCode).toBe(400)
      expect(res.json().error).toBe('Requête invalide.')
      expect(res.body).not.toContain('yesterday')
    }
    expect(
      (await app.inject({ method: 'GET', url: `${url}?state=all`, headers: b })).statusCode,
    ).toBe(404)
  })
})
