import type { Check, CheckResult, IntegrationContext, Logger } from '@switchyard/plugin-sdk'
import { defineIntegration } from '@switchyard/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import { createReadJson, runConnectionChecks } from '../src/checks/run-connection.js'
import { splitCredentials } from '../src/connections/credentials.js'
import { createSecretBox } from '../src/crypto/secrets.js'
import {
  ENVIRONMENT_QUERY,
  PROJECT_TOKEN_QUERY,
  createRailwayIntegration,
  railwayIntegration,
} from '../src/integrations/railway.js'
import type { RunnableConnection } from '../src/store/types.js'
import { USER_ID, testConfig } from './helpers.js'

const TOKEN = 'rw_SUPER_SECRET_token_123'
const NOW = Date.parse('2026-05-05T10:00:00.000Z')
const MIN = 60_000
const URL_ = 'https://backboard.railway.com/graphql/v2'
const PID = '11111111-1111-4111-8111-111111111111'
const EID = '22222222-2222-4222-8222-222222222222'

const integration = createRailwayIntegration({ now: () => NOW })
const checkOf = (id: string): Check => integration.checks.find((c) => c.id === id)!
const deployCheck = checkOf('deployments')
const inactiveCheck = checkOf('services-inactive')

interface Call {
  url: string
  init: RequestInit | undefined
  body: { query: string; variables: Record<string, unknown> }
}

type Responder = (call: Call) => Response | Promise<Response>

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })

const node = (name: string | null, dep: Record<string, unknown> | null, id = 'svc-1') => ({
  id,
  serviceName: name,
  latestDeployment: dep,
})
const dep = (status: string, over: Record<string, unknown> = {}) => ({
  id: 'dep-1',
  status,
  createdAt: new Date(NOW - 5 * MIN).toISOString(),
  ...over,
})

const tokenData = (projectId = PID, environmentId = EID) => ({
  data: { projectToken: { projectId, environmentId } },
})
const envData = (...nodes: unknown[]) => ({
  data: {
    environment: {
      id: EID,
      name: 'production',
      serviceInstances: { edges: nodes.map((n) => ({ node: n })) },
    },
  },
})

/** Routes by query document: first query returns ids, second returns the environment. */
const route =
  (...nodes: unknown[]): Responder =>
  (call) =>
    json(call.body.query === PROJECT_TOKEN_QUERY ? tokenData() : envData(...nodes))

function harness(responder: Responder | Response | object) {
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
    const call: Call = {
      url: String(input),
      init,
      body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}'),
    }
    calls.push(call)
    if (typeof responder === 'function') return (responder as Responder)(call)
    if (responder instanceof Response) return responder
    return json(responder)
  })
  const controller = new AbortController()
  const ctx: IntegrationContext = {
    credentials: Object.freeze({ token: TOKEN }),
    fetch: fetchFn as unknown as typeof fetch,
    logger,
    signal: controller.signal,
    readJson: createReadJson(),
  }
  return { ctx, calls, logs, fetchFn, controller }
}

const dump = (...parts: unknown[]) => JSON.stringify(parts)

function expectNoLeak(res: CheckResult, logs: unknown) {
  expect(dump(res, logs)).not.toContain(TOKEN)
}

describe('railway: request shape', () => {
  it('sends the exact two POST requests with the project token header', async () => {
    const h = harness(route(node('api', dep('SUCCESS'))))
    await deployCheck.run(h.ctx)
    expect(h.calls).toHaveLength(2)
    for (const c of h.calls) {
      expect(c.url).toBe(URL_)
      expect(c.init!.method).toBe('POST')
      const headers = c.init!.headers as Record<string, string>
      expect(headers['project-access-token']).toBe(TOKEN)
      expect(headers['content-type']).toBe('application/json')
      expect(headers.accept).toBe('application/json')
      expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain('authorization')
      expect(c.init!.signal).toBe(h.ctx.signal)
    }
    expect(h.calls[0]!.body).toEqual({ query: PROJECT_TOKEN_QUERY, variables: {} })
    expect(h.calls[1]!.body).toEqual({ query: ENVIRONMENT_QUERY, variables: { id: EID } })
  })

  it('query documents are fixed and contain no mutation', () => {
    expect(PROJECT_TOKEN_QUERY).not.toMatch(/mutation/i)
    expect(ENVIRONMENT_QUERY).not.toMatch(/mutation/i)
    expect(ENVIRONMENT_QUERY).toContain('$id: String!')
  })

  it('declares only the Railway host and POST', () => {
    expect(railwayIntegration.id).toBe('railway')
    expect(railwayIntegration.name).toBe('Railway')
    expect(railwayIntegration.allowedHosts).toEqual(['backboard.railway.com'])
    expect(railwayIntegration.allowedMethods).toEqual(['POST'])
    expect(railwayIntegration.credentialsSchema).toEqual([
      expect.objectContaining({ key: 'token', label: 'Token de projet Railway', secret: true }),
    ])
    expect(railwayIntegration.checks.map((c) => c.id)).toEqual(['deployments', 'services-inactive'])
  })

  it('is accepted by defineIntegration (already built through it)', () => {
    expect(Object.isFrozen(railwayIntegration)).toBe(true)
    expect(() =>
      defineIntegration({
        id: 'railway',
        name: 'Railway',
        allowedHosts: ['backboard.railway.com'],
        allowedMethods: ['POST'],
        credentialsSchema: [{ key: 'token', label: 'x', secret: true }],
        checks: [...railwayIntegration.checks],
      }),
    ).not.toThrow()
  })

  it('a missing token is a configuration error without calling fetch', async () => {
    const h = harness({})
    const ctx = { ...h.ctx, credentials: Object.freeze({}) }
    const res = await deployCheck.run(ctx)
    expect(res.status).toBe('unknown')
    expect(res.message).toBe('Configuration invalide.')
    expect(h.fetchFn).not.toHaveBeenCalled()
  })
})

describe('railway: id validation', () => {
  it.each([
    ['../x', EID],
    [PID, 'a b'],
    [PID, ''],
    ['a'.repeat(65), EID],
    [PID, '{ evil }'],
  ])('invalid ids %j / %j are unknown and stop after one request', async (pid, eid) => {
    const h = harness(tokenData(pid, eid))
    const res = await deployCheck.run(h.ctx)
    expect(res.status).toBe('unknown')
    expect(res.message).toBe('Railway injoignable ou réponse inattendue.')
    expect(h.calls).toHaveLength(1)
    expectNoLeak(res, h.logs)
  })
})

describe('railway: deployments check', () => {
  const run = async (...nodes: unknown[]) => {
    const h = harness(route(...nodes))
    const res = await deployCheck.run(h.ctx)
    expectNoLeak(res, h.logs)
    return res
  }

  it('SUCCESS is ok with details', async () => {
    const res = await run(node('api', dep('SUCCESS')))
    expect(res.status).toBe('ok')
    expect(res.checkId).toBe('deployments')
    expect(res.message).toBe('Tous les services sont déployés.')
    expect(res.details).toEqual({
      services: [
        {
          name: 'api',
          status: 'SUCCESS',
          deploymentId: 'dep-1',
          createdAt: new Date(NOW - 5 * MIN).toISOString(),
        },
      ],
      total: 1,
    })
  })

  it('SLEEPING is ok', async () => {
    expect((await run(node('api', dep('SLEEPING')))).status).toBe('ok')
  })

  it('FAILED is an error naming the service', async () => {
    const res = await run(node('api', dep('FAILED')), node('web', dep('SUCCESS'), 's2'))
    expect(res.status).toBe('error')
    expect(res.message).toBe('1 service en échec : api.')
  })

  it('CRASHED is an error and the message pluralizes', async () => {
    const res = await run(node('api', dep('CRASHED')), node('web', dep('FAILED'), 's2'))
    expect(res.status).toBe('error')
    expect(res.message).toBe('2 services en échec : api, web.')
  })

  it('the worst status wins', async () => {
    const res = await run(
      node('a', dep('SUCCESS')),
      node('b', dep('BUILDING', { createdAt: new Date(NOW - 99 * MIN).toISOString() }), 's2'),
      node('c', dep('FAILED'), 's3'),
    )
    expect(res.status).toBe('error')
  })

  it.each(['BUILDING', 'DEPLOYING', 'QUEUED', 'WAITING', 'INITIALIZING'])(
    '%s fresh is ok',
    async (status) => {
      const res = await run(
        node('a', dep(status, { createdAt: new Date(NOW - 29 * MIN).toISOString() })),
      )
      expect(res.status).toBe('ok')
      expect(res.message).toBe('Un déploiement est en cours.')
    },
  )

  it.each(['BUILDING', 'DEPLOYING', 'QUEUED', 'WAITING', 'INITIALIZING'])(
    '%s stale is a warning',
    async (status) => {
      const res = await run(
        node('a', dep(status, { createdAt: new Date(NOW - 31 * MIN).toISOString() })),
      )
      expect(res.status).toBe('warning')
      expect(res.message).toBe('1 service à vérifier : a.')
    },
  )

  it('a deployment exactly 30 minutes old is stale', async () => {
    const res = await run(
      node('a', dep('BUILDING', { createdAt: new Date(NOW - 30 * MIN).toISOString() })),
    )
    expect(res.status).toBe('warning')
  })

  it('an in-progress deployment without createdAt is a warning', async () => {
    const res = await run(node('a', dep('BUILDING', { createdAt: null })))
    expect(res.status).toBe('warning')
    expect(res.details).toMatchObject({ services: [{ name: 'a', status: 'BUILDING' }] })
    expect(dump(res.details)).not.toContain('createdAt')
  })

  it('an unknown status is a warning and stays listed', async () => {
    const res = await run(node('a', dep('WEIRD_STATE')))
    expect(res.status).toBe('warning')
    expect(res.details).toMatchObject({ services: [{ status: 'WEIRD_STATE' }] })
  })

  it('a malformed status is replaced and warns', async () => {
    const res = await run(node('a', dep('evil <script>')))
    expect(res.status).toBe('warning')
    expect(dump(res)).not.toContain('script')
  })

  it('a null latestDeployment is ignored; all-null warns', async () => {
    const mixed = await run(node('a', null), node('b', dep('SUCCESS'), 's2'))
    expect(mixed.status).toBe('ok')
    const none = await run(node('a', null))
    expect(none.status).toBe('warning')
    expect(none.message).toBe('Aucun déploiement dans cet environnement.')
  })

  it('an empty environment is a warning', async () => {
    const res = await run()
    expect(res.status).toBe('warning')
    expect(res.message).toBe('Aucun service dans cet environnement.')
  })

  it.each(['bad/name', '<script>', '', 'a'.repeat(101), null])(
    'masks the service name %j',
    async (name) => {
      const res = await run(node(name, dep('FAILED')))
      expect(res.message).toBe('1 service en échec : (nom masqué).')
      expect(dump(res)).not.toContain('script')
    },
  )

  it('accepts accented and spaced service names', async () => {
    const res = await run(node('Mon service_é-1.2', dep('FAILED')))
    expect(res.message).toBe('1 service en échec : Mon service_é-1.2.')
  })

  it('drops an invalid deployment id and ignores unknown fields', async () => {
    const res = await run(
      node('a', dep('SUCCESS', { id: 'bad id!', secretUrl: 'LEAKY_URL' }), 's1'),
    )
    expect(res.details).toMatchObject({ services: [{ name: 'a' }] })
    expect(dump(res)).not.toContain('bad id')
    expect(dump(res)).not.toContain('LEAKY_URL')
  })

  it('lists at most 15 services but reports the total', async () => {
    const nodes = Array.from({ length: 60 }, (_, i) => node(`svc-${i}`, dep('SUCCESS'), `s${i}`))
    const res = await run(...nodes)
    const details = res.details as { services: unknown[]; total: number }
    expect(details.services).toHaveLength(15)
    expect(details.total).toBe(60)
  })

  it('keeps worst-case details under the 8 KB runner cap', async () => {
    const longName = (i: number) => `${'é'.repeat(97)}${String(i).padStart(3, '0')}`
    const nodes = Array.from({ length: 60 }, (_, i) => node(longName(i), dep('CRASHED'), `s${i}`))
    const res = await run(...nodes)
    expect(Buffer.byteLength(JSON.stringify(res.details), 'utf8')).toBeLessThanOrEqual(8 * 1024)
  })

  it('skips malformed edges', async () => {
    const h = harness((call) =>
      json(
        call.body.query === PROJECT_TOKEN_QUERY
          ? tokenData()
          : {
              data: {
                environment: {
                  serviceInstances: { edges: [null, 'junk', { node: node('a', dep('SUCCESS')) }] },
                },
              },
            },
      ),
    )
    const res = await deployCheck.run(h.ctx)
    expect(res.status).toBe('ok')
  })
})

describe('railway: services-inactive check', () => {
  const run = async (...nodes: unknown[]) => {
    const h = harness(route(...nodes))
    const res = await inactiveCheck.run(h.ctx)
    expectNoLeak(res, h.logs)
    return res
  }

  it('is ok when every service has an active deployment', async () => {
    const res = await run(node('a', dep('SUCCESS')), node('b', dep('FAILED'), 's2'))
    expect(res.status).toBe('ok')
    expect(res.checkId).toBe('services-inactive')
  })

  it('is ok on an empty environment', async () => {
    expect((await run()).status).toBe('ok')
  })

  it.each(['REMOVED', 'REMOVING', 'SKIPPED'])('%s warns', async (status) => {
    const res = await run(node('old', dep(status)))
    expect(res.status).toBe('warning')
    expect(res.message).toBe('1 service arrêté ou supprimé : old.')
  })

  it('a null latestDeployment warns and lists names', async () => {
    const res = await run(
      node('a', null),
      node('b', dep('REMOVED'), 's2'),
      node('c', dep('SUCCESS'), 's3'),
    )
    expect(res.status).toBe('warning')
    expect(res.message).toBe('2 services arrêtés ou supprimés : a, b.')
    expect(res.details).toEqual({
      services: [
        { name: 'a', status: 'NO_DEPLOYMENT' },
        { name: 'b', status: 'REMOVED' },
      ],
      total: 2,
    })
  })

  it('masks unsafe names', async () => {
    const res = await run(node('<b>', null))
    expect(res.message).toBe('1 service arrêté ou supprimé : (nom masqué).')
  })
})

describe.each([
  ['deployments', deployCheck],
  ['services-inactive', inactiveCheck],
])('railway: HTTP and GraphQL mapping for %s', (name, check) => {
  const go = async (responder: Responder | Response | object) => {
    const h = harness(responder)
    const res = await check.run(h.ctx)
    expectNoLeak(res, h.logs)
    expect(res.checkId).toBe(name)
    return { res, h }
  }

  it('200 with a valid body succeeds', async () => {
    const { res } = await go(route(node('a', dep('SUCCESS'))))
    expect(res.status).not.toBe('unknown')
  })

  it('GraphQL "Not Authorized" on HTTP 200 is an error', async () => {
    const { res, h } = await go(
      json({
        data: null,
        errors: [{ message: 'Not Authorized', extensions: { code: 'UNAUTHENTICATED' } }],
      }),
    )
    expect(res.status).toBe('error')
    expect(res.message).toBe('Token Railway invalide ou sans accès à ce projet.')
    expect(res.details).toEqual({ httpStatus: 200 })
    expect(h.calls).toHaveLength(1)
  })

  it('other GraphQL errors are unknown and never echoed', async () => {
    const { res } = await go(
      json({ data: null, errors: [{ message: `LEAKY_GQL_MESSAGE ${TOKEN}` }] }),
    )
    expect(res.status).toBe('unknown')
    expect(res.message).toBe('Railway injoignable ou réponse inattendue.')
    expect(dump(res)).not.toContain('LEAKY_GQL_MESSAGE')
  })

  it('GraphQL errors on the second query are unknown', async () => {
    const { res, h } = await go((call) =>
      call.body.query === PROJECT_TOKEN_QUERY
        ? json(tokenData())
        : json({ data: null, errors: [{ message: 'boom' }] }),
    )
    expect(res.status).toBe('unknown')
    expect(h.calls).toHaveLength(2)
  })

  it.each([401, 403])('HTTP %i is an error', async (status) => {
    const { res, h } = await go(json({ error: TOKEN }, status))
    expect(res.status).toBe('error')
    expect(res.message).toBe('Token Railway invalide ou sans accès à ce projet.')
    expect(res.details).toEqual({ httpStatus: status })
    expect(h.logs.some((l) => l.level === 'warn')).toBe(true)
  })

  it('HTTP 429 is unknown with the rate limit message', async () => {
    const { res } = await go(json({}, 429, { 'retry-after': '60' }))
    expect(res.status).toBe('unknown')
    expect(res.message).toBe(
      'Limite de requêtes Railway atteinte, nouvel essai au prochain passage.',
    )
    expect(res.details).toEqual({ httpStatus: 429 })
  })

  it.each([400, 500, 502])('HTTP %i is unknown', async (status) => {
    const { res } = await go(json({}, status))
    expect(res.status).toBe('unknown')
    expect(res.message).toBe('Railway injoignable ou réponse inattendue.')
    expect(res.details).toEqual({ httpStatus: status })
  })

  it('a thrown fetch is unknown and does not leak the error', async () => {
    const h = harness(() => {
      throw new Error(`network down ${TOKEN}`)
    })
    const res = await check.run(h.ctx)
    expect(res.status).toBe('unknown')
    expectNoLeak(res, h.logs)
  })

  it('an aborted fetch is unknown', async () => {
    const h = harness(() => {
      throw new DOMException('aborted', 'AbortError')
    })
    h.controller.abort()
    expect((await check.run(h.ctx)).status).toBe('unknown')
  })

  it('invalid JSON is unknown', async () => {
    const { res } = await go(new Response('<html>nope', { status: 200 }))
    expect(res.status).toBe('unknown')
  })

  it.each([null, 'str', 42, [], {}, { data: { unrelated: true } }, { data: null }])(
    'schema mismatch %j is unknown',
    async (body) => {
      const { res } = await go(json(body))
      expect(res.status).toBe('unknown')
    },
  )

  it('content-length above 2 MB is unknown', async () => {
    const { res } = await go(
      json(tokenData(), 200, { 'content-length': String(2 * 1024 * 1024 + 1) }),
    )
    expect(res.status).toBe('unknown')
  })

  it('a body above 2 MB without content-length is unknown', async () => {
    const big = new Response(' '.repeat(2 * 1024 * 1024 + 1) + JSON.stringify(tokenData()), {
      status: 200,
    })
    big.headers.delete('content-length')
    const { res } = await go(big)
    expect(res.status).toBe('unknown')
  })

  it('never leaks the token even when the body echoes it', async () => {
    for (const status of [200, 401, 429, 500]) {
      const { res } = await go(
        json({ data: { projectToken: { projectId: TOKEN, environmentId: TOKEN } } }, status),
      )
      expect(dump(res)).not.toContain(TOKEN)
    }
  })
})

describe('railway: memoization', () => {
  it('both checks on the same ctx share one snapshot (2 requests)', async () => {
    const h = harness(route(node('a', dep('FAILED')), node('b', null, 's2')))
    const first = await deployCheck.run(h.ctx)
    const second = await inactiveCheck.run(h.ctx)
    expect(first.status).toBe('error')
    expect(second.status).toBe('warning')
    expect(h.fetchFn).toHaveBeenCalledTimes(2)
  })

  it('a failure is not cached: the second check retries once', async () => {
    let failing = true
    const h = harness((call) => {
      if (failing) {
        failing = false
        return json({}, 500)
      }
      return route(node('a', dep('SUCCESS')))(call)
    })
    const first = await deployCheck.run(h.ctx)
    expect(first.status).toBe('unknown')
    const second = await inactiveCheck.run(h.ctx)
    expect(second.status).toBe('ok')
    expect(h.fetchFn).toHaveBeenCalledTimes(3)
  })

  it('a thrown fetch does not poison the other check', async () => {
    let calls = 0
    const h = harness((call) => {
      if (calls++ === 0) throw new Error('down')
      return route(node('a', dep('SUCCESS')))(call)
    })
    expect((await deployCheck.run(h.ctx)).status).toBe('unknown')
    expect((await deployCheck.run(h.ctx)).status).toBe('ok')
  })

  it('a separate run (new credentials object) never reuses a previous snapshot', async () => {
    const h = harness(route(node('a', dep('SUCCESS'))))
    await deployCheck.run(h.ctx)
    const ctx2 = { ...h.ctx, credentials: Object.freeze({ token: TOKEN }) }
    await deployCheck.run(ctx2)
    expect(h.fetchFn).toHaveBeenCalledTimes(4)
  })

  it('a failed run leaves nothing behind for the next run', async () => {
    const bad = harness(json({}, 500))
    expect((await deployCheck.run(bad.ctx)).status).toBe('unknown')
    const good = harness(route(node('a', dep('SUCCESS'))))
    expect((await deployCheck.run(good.ctx)).status).toBe('ok')
  })
})

describe('railway: through runConnectionChecks', () => {
  const box = createSecretBox(testConfig().SWITCHYARD_ENCRYPTION_KEY)
  const CONN = '33333333-3333-4333-8333-333333333333'
  const now = new Date('2026-05-05T10:00:00.000Z')

  function conn(): RunnableConnection {
    const sealed = splitCredentials(box, integration, { token: TOKEN }, CONN, USER_ID)
    return {
      id: CONN,
      projectId: 'p',
      integrationId: 'railway',
      config: sealed.config,
      secrets: sealed.secrets,
    }
  }

  function runner(responder: Responder, target = integration) {
    const calls: Call[] = []
    const logs: unknown[] = []
    const base = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        init,
        body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}'),
      }
      calls.push(call)
      return responder(call)
    })
    const logger: Logger = {
      debug: (m, meta) => logs.push([m, meta]),
      info: (m, meta) => logs.push([m, meta]),
      warn: (m, meta) => logs.push([m, meta]),
      error: (m, meta) => logs.push([m, meta]),
    }
    const outcome = runConnectionChecks({
      integration: target,
      connection: conn(),
      userId: USER_ID,
      box,
      fetch: base as unknown as typeof fetch,
      logger,
      now,
      timeoutMs: 2000,
    })
    return { outcome, calls, logs, base }
  }

  it('runs both checks with exactly 2 fetch calls', async () => {
    const { outcome, calls, logs } = runner(route(node('a', dep('SUCCESS')), node('b', null, 's2')))
    const { results, pending } = await outcome
    await pending
    expect(results.map((r) => [r.checkId, r.status])).toEqual([
      ['deployments', 'ok'],
      ['services-inactive', 'warning'],
    ])
    expect(calls).toHaveLength(2)
    for (const c of calls) {
      expect(new URL(c.url).hostname).toBe('backboard.railway.com')
      expect(c.init!.method).toBe('POST')
      expect(c.init!.redirect).toBe('error')
      expect((c.init!.headers as Record<string, string>)['project-access-token']).toBe(TOKEN)
    }
    expect(JSON.stringify([results, logs])).not.toContain(TOKEN)
  })

  it('maps a fetch rejection to unknown results', async () => {
    const { outcome } = runner(() => {
      throw new TypeError('redirect mode is set to error')
    })
    const { results } = await outcome
    expect(results.map((r) => r.status)).toEqual(['unknown', 'unknown'])
  })

  it('blocks GET and other hosts through the guard', async () => {
    const probe: Check = {
      id: 'probe',
      title: 'probe',
      async run(ctx) {
        const blocked: boolean[] = []
        for (const attempt of [
          () => ctx.fetch(URL_),
          () => ctx.fetch(URL_, { method: 'GET' }),
          () => ctx.fetch(URL_, { method: 'PUT' }),
          () => ctx.fetch('https://evil.example/graphql/v2', { method: 'POST' }),
        ]) {
          try {
            await attempt()
            blocked.push(false)
          } catch {
            blocked.push(true)
          }
        }
        return {
          checkId: 'probe',
          status: blocked.every(Boolean) ? 'ok' : 'error',
          message: 'm',
          checkedAt: now.toISOString(),
        }
      },
    }
    const probing = defineIntegration({
      id: 'railway',
      name: 'Railway',
      allowedHosts: ['backboard.railway.com'],
      allowedMethods: ['POST'],
      credentialsSchema: [{ key: 'token', label: 'x', secret: true }],
      checks: [probe],
    })
    const { outcome, base } = runner(() => json({}), probing)
    const { results } = await outcome
    expect(results[0]!.status).toBe('ok')
    expect(base).not.toHaveBeenCalled()
  })

  it('allows POST to the Railway host', async () => {
    const { outcome, base } = runner(route())
    await outcome
    expect(base).toHaveBeenCalled()
  })
})
