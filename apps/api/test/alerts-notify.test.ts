import { describe, expect, it, vi } from 'vitest'
import {
  AlertDeliveryError,
  createChannelLimiter,
  createNotifier,
  isDiscordWebhookUrl,
  type AlertMessage,
  type Mailer,
} from '../src/alerts/notify.js'

const HOOK = 'https://discord.com/api/webhooks/123456789/abcDEF_-token123'

const message = (over: Partial<AlertMessage> = {}): AlertMessage => ({
  kind: 'opened',
  severity: 'error',
  projectId: 'p1',
  projectName: 'Mon projet',
  connectionLabel: 'prod-api',
  integrationName: 'Vercel',
  checks: [{ title: 'Déploiement', status: 'error', message: 'Build failed' }],
  at: '2026-01-01T00:00:00.000Z',
  ...over,
})

function okFetch(status = 204) {
  return vi.fn<typeof fetch>(async () => new Response(null, { status }))
}

function payloadOf(f: ReturnType<typeof okFetch>) {
  return JSON.parse(String(f.mock.calls[0]![1]!.body))
}

describe('isDiscordWebhookUrl', () => {
  it.each([
    HOOK,
    'https://discordapp.com/api/webhooks/1/a',
    'https://ptb.discord.com/api/webhooks/1/a',
    'https://canary.discord.com/api/webhooks/1/a',
  ])('accepts %s', (url) => expect(isDiscordWebhookUrl(url)).toBe(true))

  it.each([
    'https://discord.com.evil.com/api/webhooks/1/a',
    'https://evil.com/api/webhooks/1/a',
    'https://notdiscord.com/api/webhooks/1/a',
    'https://sub.discord.com/api/webhooks/1/a',
    'http://discord.com/api/webhooks/1/a',
    'https://discord.com:8443/api/webhooks/1/a',
    'https://discord.com/api/webhooks/1/a?wait=true',
    'https://discord.com/api/webhooks/1/a?',
    'https://discord.com/api/webhooks/1/a#x',
    'https://user@discord.com/api/webhooks/1/a',
    'https://user:pw@discord.com/api/webhooks/1/a',
    'https://discord.com/api/webhooks/abc/a',
    'https://discord.com/api/webhooks/1/a/b',
    'https://discord.com/api/webhooks/1/',
    'https://discord.com/other/1/a',
    `https://discord.com/api/webhooks/1/${'a'.repeat(300)}`,
    'not a url',
    '',
  ])('rejects %s', (url) => expect(isDiscordWebhookUrl(url)).toBe(false))
})

describe('sendDiscord', () => {
  it('posts one embed with no mention parsing and no redirects', async () => {
    const f = okFetch()
    const n = createNotifier({
      fetch: f as unknown as typeof fetch,
      mailer: null,
      from: 'x',
      publicAppUrl: 'https://app.example.com',
    })
    await n.sendDiscord(HOOK, message())
    const [url, init] = f.mock.calls[0]!
    expect(url).toBe(HOOK)
    expect(init!.method).toBe('POST')
    expect(init!.redirect).toBe('error')
    const body = payloadOf(f)
    expect(body.allowed_mentions).toEqual({ parse: [] })
    expect(body.embeds).toHaveLength(1)
    const embed = body.embeds[0]
    expect(embed.title).toBe('🔴 Panne : prod-api')
    expect(embed.description).toContain('Mon projet')
    expect(embed.description).toContain('Vercel')
    expect(embed.timestamp).toBe('2026-01-01T00:00:00.000Z')
    expect(embed.url).toBe('https://app.example.com/dashboard/p1')
    expect(embed.fields).toEqual([{ name: 'Déploiement', value: 'Erreur · Build failed' }])
  })

  it('uses the right title per kind and severity', async () => {
    const titles: Array<[Partial<AlertMessage>, string]> = [
      [{ severity: 'warning' }, '🟠 Avertissement : prod-api'],
      [{ kind: 'resolved', severity: 'ok' }, '✅ Résolu : prod-api'],
      [
        { kind: 'test', severity: 'ok', connectionLabel: '', integrationName: '' },
        'Test des alertes Switchyard',
      ],
    ]
    for (const [over, title] of titles) {
      const f = okFetch()
      await createNotifier({
        fetch: f as unknown as typeof fetch,
        mailer: null,
        from: 'x',
      }).sendDiscord(HOOK, message(over))
      expect(payloadOf(f).embeds[0].title).toBe(title)
      expect(payloadOf(f).embeds[0].url).toBeUndefined()
    }
  })

  it('escapes markdown and mentions in user-controlled strings', async () => {
    const f = okFetch()
    const n = createNotifier({ fetch: f as unknown as typeof fetch, mailer: null, from: 'x' })
    await n.sendDiscord(
      HOOK,
      message({
        projectName: '[click](https://evil.test) @everyone',
        connectionLabel: '**bold** <@123>',
        checks: [{ title: '_t_', status: 'ok', message: '`code` @here ~~x~~' }],
      }),
    )
    const embed = payloadOf(f).embeds[0]
    expect(embed.description).toContain('\\[click\\]\\(https://evil.test\\)')
    expect(embed.description).toContain('@\u200beveryone')
    expect(embed.title).toBe('🔴 Panne : \\*\\*bold\\*\\* \\<@\u200b123\\>')
    expect(embed.fields[0].name).toBe('\\_t\\_')
    expect(embed.fields[0].value).toContain('\\`code\\`')
    expect(embed.fields[0].value).toContain('@\u200bhere')
    expect(embed.fields[0].value).toContain('\\~\\~x\\~\\~')
  })

  it('truncates to Discord limits', async () => {
    const f = okFetch()
    const n = createNotifier({ fetch: f as unknown as typeof fetch, mailer: null, from: 'x' })
    const checks = Array.from({ length: 40 }, (_, i) => ({
      title: `t${i}${'x'.repeat(400)}`,
      status: 'error' as const,
      message: 'm'.repeat(3000),
    }))
    await n.sendDiscord(
      HOOK,
      message({ projectName: 'p'.repeat(9000), connectionLabel: 'c'.repeat(1000), checks }),
    )
    const e = payloadOf(f).embeds[0]
    expect(e.title.length).toBeLessThanOrEqual(256)
    expect(e.description.length).toBeLessThanOrEqual(4096)
    expect(e.fields.length).toBeLessThanOrEqual(25)
    let total = e.title.length + e.description.length
    for (const field of e.fields) {
      expect(field.name.length).toBeLessThanOrEqual(256)
      expect(field.value.length).toBeLessThanOrEqual(1024)
      total += field.name.length + field.value.length
    }
    expect(total).toBeLessThanOrEqual(6000)
  })

  it('does not end a truncated value with a dangling escape', async () => {
    const f = okFetch()
    const n = createNotifier({ fetch: f as unknown as typeof fetch, mailer: null, from: 'x' })
    await n.sendDiscord(
      HOOK,
      message({ checks: [{ title: 't', status: 'ok', message: '*'.repeat(2000) }] }),
    )
    const value: string = payloadOf(f).embeds[0].fields[0].value
    expect(value.length).toBeLessThanOrEqual(1024)
    expect(value.endsWith('…')).toBe(true)
    expect(/(?<!\\)(\\\\)*\\…$/.test(value)).toBe(false)
  })

  it('rejects an invalid URL without calling fetch', async () => {
    const f = okFetch()
    const n = createNotifier({ fetch: f as unknown as typeof fetch, mailer: null, from: 'x' })
    await expect(
      n.sendDiscord('https://evil.com/api/webhooks/1/a', message()),
    ).rejects.toBeInstanceOf(AlertDeliveryError)
    expect(f).not.toHaveBeenCalled()
  })

  it('maps non-2xx, throws and timeouts to a generic AlertDeliveryError', async () => {
    const bad = okFetch(429)
    const n1 = createNotifier({ fetch: bad as unknown as typeof fetch, mailer: null, from: 'x' })
    const err1 = await n1.sendDiscord(HOOK, message()).catch((e: unknown) => e)
    expect(err1).toBeInstanceOf(AlertDeliveryError)
    expect((err1 as Error).message).toContain('429')
    expect((err1 as Error).message).not.toContain('abcDEF')

    const boom = vi.fn(async () => {
      throw new Error(`connect failed ${HOOK}`)
    })
    const n2 = createNotifier({ fetch: boom as unknown as typeof fetch, mailer: null, from: 'x' })
    const err2 = await n2.sendDiscord(HOOK, message()).catch((e: unknown) => e)
    expect(err2).toBeInstanceOf(AlertDeliveryError)
    expect((err2 as Error).message).not.toContain('discord.com')

    const hang = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init!.signal!.addEventListener('abort', () => rej(new Error(`aborted ${HOOK}`)))
        }),
    )
    const n3 = createNotifier({
      fetch: hang as unknown as typeof fetch,
      mailer: null,
      from: 'x',
      timeoutMs: 20,
    })
    const err3 = await n3.sendDiscord(HOOK, message()).catch((e: unknown) => e)
    expect(err3).toBeInstanceOf(AlertDeliveryError)
    expect((err3 as Error).message).not.toContain('abcDEF')
  })

  it('honours a caller abort signal', async () => {
    const hang = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init!.signal!.addEventListener('abort', () => rej(new Error('aborted')))
        }),
    )
    const n = createNotifier({ fetch: hang as unknown as typeof fetch, mailer: null, from: 'x' })
    const ctrl = new AbortController()
    const p = n.sendDiscord(HOOK, message(), ctrl.signal)
    ctrl.abort()
    await expect(p).rejects.toBeInstanceOf(AlertDeliveryError)
  })
})

describe('sendEmail', () => {
  const mailer = () => {
    const send = vi.fn<Mailer['send']>(async () => undefined)
    return { send }
  }

  it('reports whether email is enabled', () => {
    expect(createNotifier({ mailer: null, from: 'x' }).emailEnabled).toBe(false)
    expect(createNotifier({ mailer: mailer(), from: 'x' }).emailEnabled).toBe(true)
  })

  it('throws when the mailer is null', async () => {
    const n = createNotifier({ mailer: null, from: 'x' })
    await expect(n.sendEmail('a@b.c', message())).rejects.toBeInstanceOf(AlertDeliveryError)
  })

  it('sends subject, text, html and dashboard link', async () => {
    const m = mailer()
    const n = createNotifier({
      mailer: m,
      from: 'Switchyard <a@b.c>',
      publicAppUrl: 'https://app.example.com',
    })
    await n.sendEmail('me@example.com', message())
    const mail = m.send.mock.calls[0]![0]
    expect(mail.from).toBe('Switchyard <a@b.c>')
    expect(mail.to).toBe('me@example.com')
    expect(mail.subject).toBe('[Switchyard] Panne : Mon projet · prod-api')
    expect(mail.text).toContain('https://app.example.com/dashboard/p1')
    expect(mail.html).toContain('href="https://app.example.com/dashboard/p1"')
  })

  it('strips CR/LF and control characters from the subject and caps its length', async () => {
    const m = mailer()
    const n = createNotifier({ mailer: m, from: 'x' })
    await n.sendEmail(
      'me@example.com',
      message({
        projectName: 'a\r\nBcc: evil@x.test\u0000\u0007',
        connectionLabel: 'b'.repeat(500),
      }),
    )
    const subject = m.send.mock.calls[0]![0].subject
    // eslint-disable-next-line no-control-regex
    expect(subject).not.toMatch(/[\r\n\u0000-\u001f]/)
    expect(subject.length).toBeLessThanOrEqual(200)
    expect(subject.startsWith('[Switchyard] Panne : a Bcc: evil@x.test')).toBe(true)
  })

  it('HTML-escapes every interpolated value', async () => {
    const m = mailer()
    const n = createNotifier({ mailer: m, from: 'x', publicAppUrl: 'https://app.example.com' })
    const evil = '<script>alert(1)</script>"\'&'
    await n.sendEmail(
      'me@example.com',
      message({
        projectId: 'p"><x>',
        projectName: evil,
        connectionLabel: evil,
        integrationName: evil,
        checks: [{ title: evil, status: 'error', message: evil }],
      }),
    )
    const { html } = m.send.mock.calls[0]![0]
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<x>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('maps mailer failures to a generic error without leaking details', async () => {
    const send = vi.fn(async () => {
      throw new Error('auth failed smtp://user:hunter2@mail.test')
    })
    const n = createNotifier({ mailer: { send }, from: 'x' })
    const err = await n.sendEmail('me@example.com', message()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AlertDeliveryError)
    expect((err as Error).message).not.toContain('hunter2')
  })

  it('times out a stuck mailer', async () => {
    const send = vi.fn(() => new Promise<void>(() => undefined))
    const n = createNotifier({ mailer: { send }, from: 'x', timeoutMs: 20 })
    await expect(n.sendEmail('me@example.com', message())).rejects.toBeInstanceOf(
      AlertDeliveryError,
    )
  })

  it('rejects a recipient containing CR/LF', async () => {
    const m = mailer()
    const n = createNotifier({ mailer: m, from: 'x' })
    await expect(n.sendEmail('a@b.c\r\nBcc: x@y.z', message())).rejects.toBeInstanceOf(
      AlertDeliveryError,
    )
    expect(m.send).not.toHaveBeenCalled()
  })

  it.each([
    'a@b.c, d@e.f',
    'a@b.c;d@e.f',
    'a@b.c d@e.f',
    'Alice <a@b.c>',
    '<a@b.c>',
    '"a b"@b.c',
    '"a@x.y"@b.c',
    'a@b.c\nBcc: x@y.z',
    'a@b.c\rx',
    'a\u0000@b.c',
    'a@@b.c',
    'a@b',
    'a(c)@b.c',
    `${'a'.repeat(253)}@b.c`,
    '',
  ])('rejects a recipient that is not a single plain mailbox: %j', async (to) => {
    const m = mailer()
    const n = createNotifier({ mailer: m, from: 'x' })
    await expect(n.sendEmail(to, message())).rejects.toBeInstanceOf(AlertDeliveryError)
    expect(m.send).not.toHaveBeenCalled()
  })

  it('accepts a plain mailbox', async () => {
    const m = mailer()
    const n = createNotifier({ mailer: m, from: 'x' })
    await n.sendEmail('first.last+tag@sub.example.com', message())
    expect(m.send).toHaveBeenCalledOnce()
  })
})

describe('createChannelLimiter', () => {
  it('allows max messages per window per channel, then recovers', () => {
    let t = 0
    const l = createChannelLimiter({ max: 2, windowMs: 1000, now: () => t })
    expect(l.take('a')).toBe(true)
    expect(l.take('a')).toBe(true)
    expect(l.take('a')).toBe(false)
    expect(l.take('b')).toBe(true)
    t = 999
    expect(l.take('a')).toBe(false)
    t = 1000
    expect(l.take('a')).toBe(true)
  })
})
