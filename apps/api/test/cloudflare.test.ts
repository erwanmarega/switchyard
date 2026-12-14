import { defineIntegration } from '@switchyard/plugin-sdk'
import type { Check, CheckResult, IntegrationContext, Logger } from '@switchyard/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import { createReadJson, runConnectionChecks } from '../src/checks/run-connection.js'
import { splitCredentials } from '../src/connections/credentials.js'
import { createSecretBox } from '../src/crypto/secrets.js'
import {
  cloudflareIntegration,
  createCloudflareIntegration,
} from '../src/integrations/cloudflare.js'
import type { RunnableConnection } from '../src/store/types.js'
import { USER_ID, testConfig } from './helpers.js'

const TOKEN = 'cf_SUPER_SECRET_token_123'
const LEAKY = 'LEAKY_CLOUDFLARE_ERROR_MESSAGE'
const NOW = Date.parse('2026-05-05T10:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const ZONE_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const API = 'https://api.cloudflare.com/client/v4'
const ZONE_URL = `${API}/zones/${ZONE_ID}`
const PACKS_URL = `${ZONE_URL}/ssl/certificate_packs?status=all&per_page=50`
const dnsUrl = (name: string) => `${ZONE_URL}/dns_records?name.exact=${name}&per_page=100`

const integration = createCloudflareIntegration({ now: () => NOW })
const checkOf = (id: string): Check => integration.checks.find((c) => c.id === id)!
const zoneCheck = checkOf('zone-status')
const sslCheck = checkOf('ssl-certificate')
const dnsCheck = checkOf('dns-record')
const sslModeCheck = checkOf('ssl-mode')
const settingsCheck = checkOf('zone-settings')
const settingUrl = (id: string) => `${ZONE_URL}/settings/${id}`
const MISSING_PERMISSION =
  'Permission manquante : ajoute « Zone Settings Read » au token pour activer cette vérification.'

interface Call {
  url: string
  init: RequestInit | undefined
}
type Responder = (url: string) => Response | Promise<Response>

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
const ok = (result: unknown, extra: Record<string, unknown> = {}) => ({
  success: true,
  errors: [],
  messages: [],
  result,
  ...extra,
})

const DEFAULT_CREDS = { token: TOKEN, zoneId: ZONE_ID }

function harness(
  responder: Responder | Response | unknown,
  creds: Record<string, string | undefined> = DEFAULT_CREDS,
) {
  const calls: Call[] = []
  const logs: { level: string; message: string; meta?: Record<string, unknown> }[] = []
  const rec =
    (level: string) =>
    (message: string, meta?: Record<string, unknown>): void => {
      logs.push({ level, message, meta })
    }
  const logger: Logger = {
    debug: rec('debug'),
    info: rec('info'),
    warn: rec('warn'),
    error: rec('error'),
  }
  const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (typeof responder === 'function') return (responder as Responder)(url)
    if (responder instanceof Response) return responder
    return json(responder)
  })
  const clean = Object.fromEntries(
    Object.entries(creds).filter(([, v]) => v !== undefined),
  ) as Record<string, string>
  const controller = new AbortController()
  const ctx: IntegrationContext = {
    credentials: Object.freeze(clean),
    fetch: fetchFn as unknown as typeof fetch,
    logger,
    signal: controller.signal,
    readJson: createReadJson(),
  }
  return { ctx, calls, logs, fetchFn, controller }
}

const dump = (...parts: unknown[]) => JSON.stringify(parts)
function expectNoLeak(res: CheckResult, logs: unknown) {
  const all = dump(res, logs)
  expect(all).not.toContain(TOKEN)
  expect(all).not.toContain(LEAKY)
}

const zone = (over: Record<string, unknown> = {}) => ({
  id: ZONE_ID,
  name: 'example.com',
  status: 'active',
  paused: false,
  name_servers: ['x.ns.cloudflare.com'],
  ...over,
})
const cert = (days: number, extra: Record<string, unknown> = {}) => ({
  status: 'active',
  expires_on: new Date(NOW + days * DAY).toISOString(),
  ...extra,
})
const pack = (status: string, certificates: unknown[] = [], extra = {}) => ({
  id: 'p1',
  status,
  type: 'universal',
  hosts: ['example.com'],
  certificates,
  ...extra,
})
const rec = (type: string, content: string, extra: Record<string, unknown> = {}) => ({
  type,
  name: 'example.com',
  content,
  proxied: true,
  ttl: 1,
  ...extra,
})

describe('cloudflare: request shape and declaration', () => {
  it('zone-status calls the exact zone URL with the bearer token', async () => {
    const h = harness(ok(zone()))
    await zoneCheck.run(h.ctx)
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.url).toBe(ZONE_URL)
    const init = h.calls[0]!.init!
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`)
    expect(init.method ?? 'GET').toBe('GET')
    expect(init.signal).toBe(h.ctx.signal)
  })

  it('ssl-certificate calls the exact certificate_packs URL', async () => {
    const h = harness(ok([]))
    await sslCheck.run(h.ctx)
    expect(h.calls.map((c) => c.url)).toEqual([PACKS_URL])
  })

  it('dns-record encodes the hostname in the query', async () => {
    const h = harness(ok([]), { ...DEFAULT_CREDS, hostname: 'www.example.com' })
    await dnsCheck.run(h.ctx)
    expect(h.calls.map((c) => c.url)).toEqual([dnsUrl('www.example.com')])
  })

  it('declares only the Cloudflare host and default methods', () => {
    expect(cloudflareIntegration.id).toBe('cloudflare')
    expect(cloudflareIntegration.name).toBe('Cloudflare')
    expect(cloudflareIntegration.allowedHosts).toEqual(['api.cloudflare.com'])
    expect(cloudflareIntegration.allowedMethods).toBeUndefined()
    expect(cloudflareIntegration.checks.map((c) => c.id)).toEqual([
      'zone-status',
      'ssl-certificate',
      'dns-record',
      'ssl-mode',
      'zone-settings',
    ])
  })

  it('declares a credentials schema accepted by defineIntegration', () => {
    const byKey = Object.fromEntries(cloudflareIntegration.credentialsSchema.map((f) => [f.key, f]))
    expect(byKey.token).toMatchObject({ secret: true })
    expect(byKey.token!.optional).toBeFalsy()
    expect(byKey.zoneId).toMatchObject({ secret: false, pattern: '[a-f0-9]{32}' })
    expect(byKey.hostname).toMatchObject({ secret: false, optional: true })
    expect(byKey.expectedTarget).toMatchObject({ secret: false, optional: true })
    expect(byKey.token!.help).toContain('Zone Settings Read')
    expect(byKey.token!.help!.length).toBeLessThanOrEqual(400)
    for (const f of cloudflareIntegration.credentialsSchema) {
      if (f.pattern) expect(f.pattern.length).toBeLessThanOrEqual(200)
    }
    expect(() =>
      defineIntegration({
        id: 'x',
        name: 'X',
        allowedHosts: ['api.cloudflare.com'],
        credentialsSchema: cloudflareIntegration.credentialsSchema,
        checks: [],
      }),
    ).not.toThrow()
  })
})

describe('cloudflare: zone-status', () => {
  const go = async (z: Record<string, unknown>) => {
    const h = harness(ok(z))
    const res = await zoneCheck.run(h.ctx)
    expectNoLeak(res, h.logs)
    return res
  }

  it('active and not paused is ok with details', async () => {
    const res = await go(zone())
    expect(res.status).toBe('ok')
    expect(res.checkId).toBe('zone-status')
    expect(res.details).toEqual({ status: 'active', paused: false, zone: 'example.com' })
    expect(dump(res)).not.toContain('ns.cloudflare.com')
  })

  it('paused is a warning', async () => {
    const res = await go(zone({ paused: true }))
    expect(res.status).toBe('warning')
    expect(res.message).toContain('en pause')
  })

  it.each(['pending', 'initializing'])('%s is a warning', async (status) => {
    expect((await go(zone({ status }))).status).toBe('warning')
  })

  it('moved is an error', async () => {
    expect((await go(zone({ status: 'moved' }))).status).toBe('error')
  })

  it('an unknown status is a warning and unsanitary values are dropped', async () => {
    const res = await go(zone({ status: 'Evil <x>', name: 'bad name!' }))
    expect(res.status).toBe('warning')
    expect(res.details).toEqual({ paused: false })
  })

  it('a missing paused flag on an active zone is a warning', async () => {
    const z = zone()
    delete (z as Record<string, unknown>).paused
    expect((await go(z)).status).toBe('warning')
  })
})

describe('cloudflare: ssl-certificate', () => {
  const go = async (packs: unknown[], extra: Record<string, unknown> = {}) => {
    const h = harness(ok(packs, extra))
    const res = await sslCheck.run(h.ctx)
    expectNoLeak(res, h.logs)
    return res
  }

  it('is ok with details when expiry is far enough', async () => {
    const res = await go([pack('active', [cert(60)])])
    expect(res.status).toBe('ok')
    expect(res.details).toEqual({
      expiresOn: new Date(NOW + 60 * DAY).toISOString(),
      daysLeft: 60,
    })
  })

  it('exactly 14 days left is ok, just under is a warning', async () => {
    expect((await go([pack('active', [cert(14)])])).status).toBe('ok')
    const res = await go([pack('active', [cert(14 - 1 / 1440)])])
    expect(res.status).toBe('warning')
    expect(res.details).toMatchObject({ daysLeft: 13 })
  })

  it('expired (past or now) is an error', async () => {
    expect((await go([pack('active', [cert(-1)])])).status).toBe('error')
    expect((await go([pack('active', [cert(0)])])).status).toBe('error')
  })

  it('uses the earliest expiry across active packs', async () => {
    const res = await go([pack('active', [cert(90)]), pack('active', [cert(5), cert(30)])])
    expect(res.status).toBe('warning')
    expect(res.details).toMatchObject({ daysLeft: 5 })
  })

  it('no packs or no active pack is an error', async () => {
    expect((await go([])).status).toBe('error')
    const res = await go([pack('pending_validation', [cert(90)])])
    expect(res.status).toBe('error')
  })

  it('a healthy active pack plus an expired or timed-out pack is a warning', async () => {
    for (const status of ['expired', 'pending_validation_timed_out']) {
      const res = await go([pack('active', [cert(90)]), pack(status, [cert(-10)])])
      expect(res.status).toBe('warning')
      expect(res.details).toMatchObject({ problemStatuses: [status] })
    }
  })

  it('other non-active statuses do not warn', async () => {
    const res = await go([pack('active', [cert(90)]), pack('pending_issuance')])
    expect(res.status).toBe('ok')
  })

  it('an active pack without a readable expiry is a warning', async () => {
    const res = await go([pack('active', [{ expires_on: 'not a date' }])])
    expect(res.status).toBe('warning')
    expect(res.details).not.toHaveProperty('expiresOn')
  })

  it('marks partial when more pages exist', async () => {
    const res = await go([pack('active', [cert(60)])], { result_info: { total_pages: 3 } })
    expect(res.status).toBe('ok')
    expect(res.details).toMatchObject({ partial: true })
    expect(res.message).toContain('partiel')
  })

  it('a single page is not partial', async () => {
    const res = await go([pack('active', [cert(60)])], { result_info: { total_pages: 1 } })
    expect(res.details).not.toHaveProperty('partial')
  })

  it('drops unsanitary pack statuses', async () => {
    const res = await go([pack('active', [cert(90)]), pack('EVIL_timed_out<script>')])
    expect(res.status).toBe('ok')
    expect(dump(res)).not.toContain('script')
  })
})

describe('cloudflare: dns-record', () => {
  const route =
    (records: unknown[], zoneBody: unknown = zone()): Responder =>
    (url) =>
      url.includes('/dns_records') ? json(ok(records)) : json(ok(zoneBody))
  const go = async (
    records: unknown[],
    creds: Record<string, string | undefined> = DEFAULT_CREDS,
  ) => {
    const h = harness(route(records), creds)
    const res = await dnsCheck.run(h.ctx)
    expectNoLeak(res, h.logs)
    return { res, h }
  }

  it('defaults the hostname to the zone name', async () => {
    const { res, h } = await go([rec('A', '203.0.113.7')])
    expect(h.calls.map((c) => c.url)).toEqual([ZONE_URL, dnsUrl('example.com')])
    expect(res.status).toBe('ok')
    expect(res.details).toEqual({
      hostname: 'example.com',
      records: [{ type: 'A', content: '203.0.113.7', proxied: true }],
    })
  })

  it('uses the configured hostname without fetching the zone', async () => {
    const { h } = await go([rec('A', '203.0.113.7')], {
      ...DEFAULT_CREDS,
      hostname: 'app.example.com',
    })
    expect(h.calls.map((c) => c.url)).toEqual([dnsUrl('app.example.com')])
  })

  it('keeps only A, AAAA and CNAME; none is an error', async () => {
    const { res } = await go([rec('TXT', 'v=spf1'), rec('MX', 'mail.example.com')])
    expect(res.status).toBe('error')
    expect(res.message).toBe('Aucun enregistrement A, AAAA ou CNAME pour example.com.')
  })

  it('no record at all is an error', async () => {
    expect((await go([])).res.status).toBe('error')
  })

  const withTarget = (expectedTarget: string) => ({ ...DEFAULT_CREDS, expectedTarget })

  it('matches expectedTarget', async () => {
    const { res } = await go([rec('A', '203.0.113.7')], withTarget('203.0.113.7'))
    expect(res.status).toBe('ok')
    expect(res.details).toMatchObject({ expected: '203.0.113.7' })
  })

  it('matches case-insensitively and ignores one trailing dot on either side', async () => {
    expect(
      (await go([rec('CNAME', 'Target.Example.NET.')], withTarget('target.example.net'))).res
        .status,
    ).toBe('ok')
    expect(
      (await go([rec('CNAME', 'target.example.net')], withTarget('TARGET.example.net.'))).res
        .status,
    ).toBe('ok')
  })

  it('mismatch is an error listing found contents', async () => {
    const { res } = await go(
      [rec('A', '198.51.100.1'), rec('AAAA', '2001:db8::1')],
      withTarget('203.0.113.7'),
    )
    expect(res.status).toBe('error')
    expect(res.message).toBe('example.com ne pointe plus vers 203.0.113.7.')
    expect(res.details).toMatchObject({
      hostname: 'example.com',
      expected: '203.0.113.7',
      found: ['198.51.100.1', '2001:db8::1'],
    })
  })

  it('drops malformed contents and caps the list at 20', async () => {
    const many = Array.from({ length: 25 }, (_, i) => rec('A', `10.0.0.${i}`))
    const { res } = await go([rec('CNAME', 'bad content <x>'), ...many], withTarget('203.0.113.7'))
    const found = (res.details as { found: string[] }).found
    expect(found).toHaveLength(20)
    expect(dump(res)).not.toContain('<x>')
  })

  it('omits proxied when it is not a boolean', async () => {
    const { res } = await go([rec('A', '203.0.113.7', { proxied: 'yes' })])
    expect(res.details).toMatchObject({ records: [{ type: 'A', content: '203.0.113.7' }] })
    expect(dump(res.details)).not.toContain('proxied')
  })

  it('an invalid zone name from the API is unknown', async () => {
    const h = harness(route([], zone({ name: 'a..b' })))
    expect((await dnsCheck.run(h.ctx)).status).toBe('unknown')
    expect(h.calls).toHaveLength(1)
  })
})

describe('cloudflare: memoization of the zone fetch', () => {
  it('fetches the zone once for checks sharing the same credentials object', async () => {
    const h = harness((url: string) =>
      url.includes('/dns_records') ? json(ok([rec('A', '1.2.3.4')])) : json(ok(zone())),
    )
    await zoneCheck.run(h.ctx)
    await dnsCheck.run(h.ctx)
    expect(h.calls.filter((c) => c.url === ZONE_URL)).toHaveLength(1)
  })

  it('does not cache failures', async () => {
    let n = 0
    const h = harness((url: string) => {
      if (url.includes('/dns_records')) return json(ok([]))
      return n++ === 0 ? json({}, 500) : json(ok(zone()))
    })
    expect((await zoneCheck.run(h.ctx)).status).toBe('unknown')
    expect((await dnsCheck.run(h.ctx)).status).toBe('error')
    expect(h.calls.filter((c) => c.url === ZONE_URL)).toHaveLength(2)
  })
})

const okBodies: [string, Check, unknown][] = [
  ['zone-status', zoneCheck, ok(zone())],
  ['ssl-certificate', sslCheck, ok([pack('active', [cert(60)])])],
  ['dns-record', dnsCheck, ok([])],
]

describe.each(okBodies)('cloudflare: HTTP mapping for %s', (_name, check, okBody) => {
  const creds = { ...DEFAULT_CREDS, hostname: 'example.com' }
  const go = async (responder: Responder | Response | unknown) => {
    const h = harness(responder, creds)
    const res = await check.run(h.ctx)
    expectNoLeak(res, h.logs)
    return { res, h }
  }

  it('200 with a valid envelope is not unknown', async () => {
    expect((await go(okBody)).res.status).not.toBe('unknown')
  })

  it.each([400, 401, 403])(
    '%i is an invalid-token error and never echoes messages',
    async (status) => {
      const { res, h } = await go(
        json({ success: false, errors: [{ code: 9109, message: `${LEAKY} ${TOKEN}` }] }, status),
      )
      expect(res.status).toBe('error')
      expect(res.message).toBe('Token Cloudflare invalide ou sans permission sur cette zone.')
      expect(res.details).toEqual({ httpStatus: status })
      expect(h.logs.some((l) => l.level === 'warn')).toBe(true)
    },
  )

  it('404 is a zone-not-found error', async () => {
    const { res } = await go(
      json({ success: false, errors: [{ code: 7003, message: LEAKY }] }, 404),
    )
    expect(res.status).toBe('error')
    expect(res.message).toBe('Zone Cloudflare introuvable.')
    expect(res.details).toEqual({ httpStatus: 404 })
  })

  it('429 is unknown', async () => {
    const { res } = await go(json({}, 429))
    expect(res.status).toBe('unknown')
    expect(res.details).toEqual({ httpStatus: 429 })
  })

  it.each([500, 502])('%i is unknown with the generic message', async (status) => {
    const { res } = await go(json({ errors: [{ message: LEAKY }] }, status))
    expect(res.status).toBe('unknown')
    expect(res.message).toBe('Cloudflare injoignable ou réponse inattendue.')
    expect(res.details).toEqual({ httpStatus: status })
  })

  it('success:false on a 200 is unknown, exposing numeric codes only', async () => {
    const { res } = await go(
      json({ success: false, errors: [{ code: 1000, message: LEAKY }], result: null }),
    )
    expect(res.status).toBe('unknown')
    expect(res.details).toEqual({ httpStatus: 200, errorCodes: [1000] })
  })

  it('a thrown fetch is unknown and does not leak the error', async () => {
    const h = harness(() => {
      throw new Error(`network down ${TOKEN}`)
    }, creds)
    const res = await check.run(h.ctx)
    expect(res.status).toBe('unknown')
    expectNoLeak(res, h.logs)
  })

  it('an aborted fetch is unknown', async () => {
    const h = harness(() => {
      throw new DOMException('aborted', 'AbortError')
    }, creds)
    h.controller.abort()
    expect((await check.run(h.ctx)).status).toBe('unknown')
  })

  it('invalid JSON is unknown', async () => {
    expect((await go(new Response('<html>nope', { status: 200 }))).res.status).toBe('unknown')
  })

  it.each([null, 'str', 42, [], { unrelated: true }])(
    'envelope mismatch %j is unknown',
    async (body) => {
      expect((await go(json(body))).res.status).toBe('unknown')
    },
  )

  it('a wrong result shape is unknown', async () => {
    expect((await go(ok('nope'))).res.status).toBe('unknown')
  })

  it('content-length above 2 MB is unknown', async () => {
    const r = json(okBody, 200, { 'content-length': String(2 * 1024 * 1024 + 1) })
    expect((await go(r)).res.status).toBe('unknown')
  })

  it('a body above 2 MB without content-length is unknown', async () => {
    const big = new Response(' '.repeat(2 * 1024 * 1024 + 1) + JSON.stringify(okBody), {
      status: 200,
    })
    big.headers.delete('content-length')
    expect((await go(big)).res.status).toBe('unknown')
  })
})

describe.each([
  ['zone-status', zoneCheck],
  ['ssl-certificate', sslCheck],
  ['dns-record', dnsCheck],
])('cloudflare: configuration for %s', (_name, check) => {
  const bad = async (creds: Record<string, string | undefined>) => {
    const h = harness({}, creds)
    const res = await check.run(h.ctx)
    expect(res.status).toBe('unknown')
    expect(res.message).toBe('Configuration invalide.')
    expect(h.fetchFn).not.toHaveBeenCalled()
    expectNoLeak(res, h.logs)
  }

  it.each(['../x', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), '', 'a/b' + 'c'.repeat(29)])(
    'rejects zoneId %j without calling fetch',
    (zoneId) => bad({ token: TOKEN, zoneId }),
  )
  it('rejects a missing zoneId', () => bad({ token: TOKEN }))
  it('rejects a missing token', () => bad({ zoneId: ZONE_ID }))
  it('rejects an empty token', () => bad({ token: '', zoneId: ZONE_ID }))
})

describe('cloudflare: dns-record configuration', () => {
  const bad = async (extra: Record<string, string>) => {
    const h = harness({}, { ...DEFAULT_CREDS, ...extra })
    const res = await dnsCheck.run(h.ctx)
    expect(res.status).toBe('unknown')
    expect(res.message).toBe('Configuration invalide.')
    expect(h.fetchFn).not.toHaveBeenCalled()
  }

  it.each([
    'a..b.com',
    '.example.com',
    'example.com.',
    '-a.example.com',
    'a-.example.com',
    'a b.com',
    'a/b.com',
    'a?x=1.com',
    `${'a'.repeat(64)}.com`,
    `${'a.'.repeat(130)}com`,
  ])('rejects hostname %j', (hostname) => bad({ hostname }))

  it.each(['bad target', 'a/b', 'x?y', 'a'.repeat(254)])(
    'rejects expectedTarget %j',
    (expectedTarget) => bad({ expectedTarget }),
  )

  it('treats empty optional values as unset', async () => {
    const h = harness(
      (url: string) =>
        url.includes('/dns_records') ? json(ok([rec('A', '1.2.3.4')])) : json(ok(zone())),
      { ...DEFAULT_CREDS, hostname: '', expectedTarget: '' },
    )
    const res = await dnsCheck.run(h.ctx)
    expect(res.status).toBe('ok')
    expect(h.calls[1]!.url).toBe(dnsUrl('example.com'))
  })
})

const settingBody = (value: unknown, extra: Record<string, unknown> = {}) =>
  ok({ id: 'x', value, editable: true, modified_on: null, ...extra })

function settingsResponder(values: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return (url: string) => {
    const id = url.split('/settings/')[1]!
    return json(settingBody(values[id], extra[id] as Record<string, unknown> | undefined))
  }
}

describe('cloudflare: ssl-mode', () => {
  const go = async (ssl: unknown, tls: unknown = '1.2') => {
    const h = harness(settingsResponder({ ssl, min_tls_version: tls }))
    const res = await sslModeCheck.run(h.ctx)
    expectNoLeak(res, h.logs)
    return { res, h }
  }

  it('calls the exact settings URLs sequentially with the bearer token', async () => {
    const { h } = await go('strict')
    expect(h.calls.map((c) => c.url)).toEqual([settingUrl('ssl'), settingUrl('min_tls_version')])
    for (const c of h.calls) {
      expect((c.init!.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`)
      expect(c.init!.signal).toBe(h.ctx.signal)
    }
  })

  it('off is an error', async () => {
    const { res } = await go('off')
    expect(res.status).toBe('error')
    expect(res.message).toBe(
      "Le SSL est désactivé : le site n'est pas servi en HTTPS par Cloudflare.",
    )
    expect(res.details).toEqual({ ssl: 'off', minTlsVersion: '1.2' })
  })

  it('flexible is a warning', async () => {
    const { res } = await go('flexible')
    expect(res.status).toBe('warning')
    expect(res.message).toBe(
      'Mode SSL Flexible : le trafic entre Cloudflare et ton serveur passe en clair. Passe en Full (strict).',
    )
  })

  it('full is ok with a recommendation', async () => {
    const { res } = await go('full')
    expect(res.status).toBe('ok')
    expect(res.message).toBe(
      "Mode SSL Full (le certificat du serveur n'est pas validé : Full (strict) est recommandé).",
    )
  })

  it('strict is ok', async () => {
    const { res } = await go('strict', '1.3')
    expect(res.status).toBe('ok')
    expect(res.message).toBe('Mode SSL Full (strict).')
    expect(res.details).toEqual({ ssl: 'strict', minTlsVersion: '1.3' })
  })

  it.each(['origin_pull', 42, null, undefined])('unexpected value %j is a warning', async (v) => {
    const { res } = await go(v)
    expect(res.status).toBe('warning')
    expect(res.message).toContain('valeur inattendue')
  })

  it.each(['1.0', '1.1'])('min TLS %s raises ok to warning', async (tls) => {
    const { res } = await go('strict', tls)
    expect(res.status).toBe('warning')
    expect(res.message).toBe(
      'Mode SSL Full (strict). TLS 1.0/1.1 encore accepté : passe la version minimale à 1.2.',
    )
    expect(res.details).toEqual({ ssl: 'strict', minTlsVersion: tls })
  })

  it('old TLS never downgrades an error and messages are combined', async () => {
    const { res } = await go('off', '1.0')
    expect(res.status).toBe('error')
    expect(res.message).toContain('Le SSL est désactivé')
    expect(res.message).toContain('TLS 1.0/1.1 encore accepté')
  })

  it('flexible plus old TLS is a warning with both messages', async () => {
    const { res } = await go('flexible', '1.1')
    expect(res.status).toBe('warning')
    expect(res.message).toContain('Flexible')
    expect(res.message).toContain('TLS 1.0/1.1')
  })

  it('never echoes unexpected strings in details or message', async () => {
    const { res } = await go('Evil <script>', '9.9 <b>')
    expect(res.status).toBe('warning')
    expect(res.details).toEqual({})
    expect(dump(res)).not.toContain('script')
    expect(dump(res)).not.toContain('<b>')
  })
})

describe('cloudflare: zone-settings', () => {
  const GOOD = { development_mode: 'off', security_level: 'medium', always_use_https: 'on' }
  const go = async (values: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => {
    const h = harness(settingsResponder({ ...GOOD, ...values }, extra))
    const res = await settingsCheck.run(h.ctx)
    expectNoLeak(res, h.logs)
    return { res, h }
  }

  it('calls the exact settings URLs in order', async () => {
    const { h } = await go()
    expect(h.calls.map((c) => c.url)).toEqual([
      settingUrl('development_mode'),
      settingUrl('security_level'),
      settingUrl('always_use_https'),
    ])
  })

  it('is ok when nothing is forgotten', async () => {
    const { res } = await go()
    expect(res.status).toBe('ok')
    expect(res.message).toBe('Aucun réglage oublié.')
    expect(res.details).toEqual({
      developmentMode: 'off',
      securityLevel: 'medium',
      alwaysUseHttps: 'on',
    })
  })

  it('development mode on without time_remaining', async () => {
    const { res } = await go({ development_mode: 'on' })
    expect(res.status).toBe('warning')
    expect(res.message).toBe('Le Development Mode est actif (cache désactivé).')
  })

  it('development mode on with time_remaining reports minutes', async () => {
    const { res } = await go(
      { development_mode: 'on' },
      { development_mode: { time_remaining: 3000 } },
    )
    expect(res.status).toBe('warning')
    expect(res.message).toBe('Le Development Mode est actif (cache désactivé) : il reste 50 min.')
  })

  it.each([0, -120, false])(
    'development mode on with time_remaining %j has no minutes',
    async (t) => {
      const { res } = await go(
        { development_mode: 'on' },
        { development_mode: { time_remaining: t } },
      )
      expect(res.status).toBe('warning')
      expect(res.message).toBe('Le Development Mode est actif (cache désactivé).')
    },
  )

  it('under_attack is a warning', async () => {
    const { res } = await go({ security_level: 'under_attack' })
    expect(res.status).toBe('warning')
    expect(res.message).toBe(
      'Le mode Under Attack est actif : les visiteurs voient une page de vérification.',
    )
  })

  it.each(['off', 'essentially_off'])('security level %s is a warning', async (level) => {
    const { res } = await go({ security_level: level })
    expect(res.status).toBe('warning')
    expect(res.message).toBe('Le niveau de sécurité est désactivé.')
  })

  it.each(['low', 'medium', 'high'])('security level %s is fine', async (level) => {
    expect((await go({ security_level: level })).res.status).toBe('ok')
  })

  it('always_use_https off is a warning', async () => {
    const { res } = await go({ always_use_https: 'off' })
    expect(res.status).toBe('warning')
    expect(res.message).toBe(
      'Always Use HTTPS est désactivé : les visiteurs peuvent rester en HTTP.',
    )
  })

  it('combines multiple warnings', async () => {
    const { res } = await go({
      development_mode: 'on',
      security_level: 'under_attack',
      always_use_https: 'off',
    })
    expect(res.status).toBe('warning')
    expect(res.message).toContain('Development Mode')
    expect(res.message).toContain('Under Attack')
    expect(res.message).toContain('Always Use HTTPS')
  })

  it('never echoes unexpected strings', async () => {
    const { res } = await go({ security_level: 'Evil <script>', always_use_https: 'x y' })
    expect(res.status).toBe('ok')
    expect(res.details).toEqual({ developmentMode: 'off', alwaysUseHttps: undefined })
    expect(dump(res)).not.toContain('script')
  })
})

describe.each([
  ['ssl-mode', sslModeCheck, settingBody('strict')],
  ['zone-settings', settingsCheck, settingBody('off')],
])('cloudflare: HTTP mapping for settings check %s', (_name, check, okBody) => {
  const go = async (responder: Responder | Response | unknown) => {
    const h = harness(responder)
    const res = await check.run(h.ctx)
    expectNoLeak(res, h.logs)
    return { res, h }
  }

  it('403 is a missing-permission warning, not an invalid token', async () => {
    const { res, h } = await go(
      json({ success: false, errors: [{ code: 9109, message: `${LEAKY} ${TOKEN}` }] }, 403),
    )
    expect(res.status).toBe('warning')
    expect(res.message).toBe(MISSING_PERMISSION)
    expect(res.message).not.toContain('Token Cloudflare invalide')
    expect(res.details).toEqual({ missingPermission: 'Zone Settings Read' })
    expect(h.logs.some((l) => l.level === 'warn')).toBe(true)
  })

  it.each([400, 401])(
    '%i with an envelope error code is a missing-permission warning',
    async (status) => {
      const { res } = await go(
        json({ success: false, errors: [{ code: 9109, message: LEAKY }], result: null }, status),
      )
      expect(res.status).toBe('warning')
      expect(res.message).toBe(MISSING_PERMISSION)
      expect(res.details).toEqual({ missingPermission: 'Zone Settings Read' })
    },
  )

  it.each([400, 401])(
    '%i without a usable envelope stays an invalid-token error',
    async (status) => {
      const { res } = await go(new Response('nope', { status }))
      expect(res.status).toBe('error')
      expect(res.message).toBe('Token Cloudflare invalide ou sans permission sur cette zone.')
    },
  )

  it('a missing permission on a later call is also reported', async () => {
    const { res, h } = await go((url: string) =>
      url.endsWith('/ssl') || url.endsWith('/development_mode')
        ? json(settingBody('off'))
        : json({ success: false, errors: [{ code: 1 }] }, 403),
    )
    expect(res.status).toBe('warning')
    expect(res.message).toBe(MISSING_PERMISSION)
    expect(h.calls.length).toBeGreaterThan(1)
  })

  it('404 is a zone-not-found error', async () => {
    const { res } = await go(json({ success: false, errors: [{ message: LEAKY }] }, 404))
    expect(res.status).toBe('error')
    expect(res.message).toBe('Zone Cloudflare introuvable.')
  })

  it('429 is unknown', async () => {
    expect((await go(json({}, 429))).res.status).toBe('unknown')
  })

  it('500 is unknown with the generic message', async () => {
    const { res } = await go(json({ errors: [{ message: LEAKY }] }, 500))
    expect(res.status).toBe('unknown')
    expect(res.message).toBe('Cloudflare injoignable ou réponse inattendue.')
  })

  it('invalid JSON is unknown', async () => {
    expect((await go(new Response('<html>nope', { status: 200 }))).res.status).toBe('unknown')
  })

  it('a wrong result shape is unknown', async () => {
    expect((await go(ok('nope'))).res.status).toBe('unknown')
  })

  it('a thrown fetch and an aborted signal are unknown', async () => {
    const h = harness(() => {
      throw new DOMException('aborted', 'AbortError')
    })
    h.controller.abort()
    expect((await check.run(h.ctx)).status).toBe('unknown')
    expect(h.calls).toHaveLength(1)
  })

  it('200 with a valid envelope is not unknown', async () => {
    expect((await go(okBody)).res.status).not.toBe('unknown')
  })

  it('rejects a missing token or invalid zoneId without calling fetch', async () => {
    for (const creds of [{ zoneId: ZONE_ID }, { token: TOKEN, zoneId: '../x' }]) {
      const h = harness({}, creds)
      const res = await check.run(h.ctx)
      expect(res.status).toBe('unknown')
      expect(res.message).toBe('Configuration invalide.')
      expect(h.fetchFn).not.toHaveBeenCalled()
    }
  })
})

describe('cloudflare: through runConnectionChecks', () => {
  const box = createSecretBox(testConfig().SWITCHYARD_ENCRYPTION_KEY)
  const CONN = '33333333-3333-4333-8333-333333333333'
  const real = cloudflareIntegration
  const now = new Date('2026-05-05T10:00:00.000Z')

  function conn(creds: Record<string, string> = DEFAULT_CREDS) {
    const sealed = splitCredentials(box, real, creds, CONN, USER_ID)
    return {
      id: CONN,
      projectId: 'p',
      integrationId: 'cloudflare',
      config: sealed.config,
      secrets: sealed.secrets,
    } satisfies RunnableConnection
  }

  function runner(responder: Responder, creds?: Record<string, string>) {
    const calls: Call[] = []
    const logs: unknown[] = []
    const base = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return responder(String(input))
    })
    const logger: Logger = {
      debug: (m, meta) => logs.push([m, meta]),
      info: (m, meta) => logs.push([m, meta]),
      warn: (m, meta) => logs.push([m, meta]),
      error: (m, meta) => logs.push([m, meta]),
    }
    const outcome = runConnectionChecks({
      integration: real,
      connection: conn(creds),
      userId: USER_ID,
      box,
      fetch: base as unknown as typeof fetch,
      logger,
      now,
      timeoutMs: 2000,
    })
    return { outcome, calls, logs }
  }

  const route: Responder = (url) => {
    if (url.includes('/settings/')) {
      const id = url.split('/settings/')[1]!
      const values: Record<string, string> = {
        ssl: 'strict',
        min_tls_version: '1.2',
        development_mode: 'off',
        security_level: 'medium',
        always_use_https: 'on',
      }
      return json(ok({ id, value: values[id] }))
    }
    if (url.includes('/dns_records')) return json(ok([rec('A', '203.0.113.7')]))
    if (url.includes('/ssl/'))
      return json(
        ok([
          pack('active', [cert(60, { expires_on: new Date(Date.now() + 60 * DAY).toISOString() })]),
        ]),
      )
    return json(ok(zone()))
  }

  it('runs the five checks, calls the zone once, only on the Cloudflare host', async () => {
    const { outcome, calls, logs } = runner(route)
    const { results, pending } = await outcome
    await pending
    expect(results.map((r) => [r.checkId, r.status])).toEqual([
      ['zone-status', 'ok'],
      ['ssl-certificate', 'ok'],
      ['dns-record', 'ok'],
      ['ssl-mode', 'ok'],
      ['zone-settings', 'ok'],
    ])
    expect(calls.filter((c) => c.url === ZONE_URL)).toHaveLength(1)
    expect(new Set(calls.map((c) => new URL(c.url).hostname))).toEqual(
      new Set(['api.cloudflare.com']),
    )
    expect(dump(results, logs)).not.toContain(TOKEN)
  })

  it('passes redirect: error and the bearer token to the underlying fetch', async () => {
    const { outcome, calls } = runner(route)
    await outcome
    for (const c of calls) {
      expect(c.init!.redirect).toBe('error')
      expect((c.init!.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`)
    }
  })

  it('redacts the token echoed by the API', async () => {
    const { outcome, logs } = runner(() =>
      json({ success: false, errors: [{ code: 1, message: TOKEN }] }, 403),
    )
    const { results } = await outcome
    expect(results.map((r) => r.status)).toEqual(['error', 'error', 'error', 'warning', 'warning'])
    expect(dump(results, logs)).not.toContain(TOKEN)
  })

  it('maps a redirect refusal (fetch rejection) to unknown results', async () => {
    const { outcome } = runner(() => {
      throw new TypeError('redirect mode is set to error')
    })
    const { results } = await outcome
    expect(results.map((r) => r.status)).toEqual([
      'unknown',
      'unknown',
      'unknown',
      'unknown',
      'unknown',
    ])
  })

  it('blocks a plugin call to another host through the guard', async () => {
    const evil = {
      ...real,
      checks: [
        {
          id: 'evil',
          title: 'evil',
          async run(ctx: IntegrationContext) {
            let blocked = false
            try {
              await ctx.fetch('https://evil.example/steal')
            } catch {
              blocked = true
            }
            return {
              checkId: 'evil',
              status: blocked ? ('ok' as const) : ('error' as const),
              message: 'm',
              checkedAt: now.toISOString(),
            }
          },
        },
      ],
    }
    const base = vi.fn(async () => json({}))
    const outcome = await runConnectionChecks({
      integration: evil,
      connection: conn(),
      userId: USER_ID,
      box,
      fetch: base as unknown as typeof fetch,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
      now,
    })
    expect(outcome.results[0]!.status).toBe('ok')
    expect(base).not.toHaveBeenCalled()
  })
})
