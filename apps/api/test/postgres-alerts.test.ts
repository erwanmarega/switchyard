// Opt-in integration tests (alert channels and incidents) against a real Postgres.
// Skipped unless SWITCHYARD_TEST_DATABASE_URL is set; see postgres-store.test.ts.
import { randomUUID } from 'node:crypto'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPostgresStore } from '../src/store/postgres.js'
import {
  HISTORY_MAX_SEGMENTS,
  LIMITS,
  LimitError,
  type NewAlertChannel,
  type Store,
} from '../src/store/types.js'
import { createMemoryStore } from './support/memory-store.js'

const url = process.env.SWITCHYARD_TEST_DATABASE_URL

const discord = (over: Partial<NewAlertChannel> = {}): NewAlertChannel => ({
  id: randomUUID(),
  kind: 'discord',
  label: 'Ops',
  config: {},
  secret: 'sealed-webhook',
  enabled: true,
  ...over,
})
const email = (over: Partial<NewAlertChannel> = {}): NewAlertChannel => ({
  id: randomUUID(),
  kind: 'email',
  label: 'Mail',
  config: {},
  secret: null,
  enabled: true,
  ...over,
})

type Setup = {
  store: Store
  A: string
  B: string
  connection: (user: string, p: string) => Promise<string>
}

/** Behaviour shared by the Postgres and the in-memory stores. */
function sharedSuite(setup: () => Setup) {
  const project = (user: string) => setup().store.createProject(user, 'P')

  it('creates, reads, updates and deletes channels without exposing secrets', async () => {
    const { store, A } = setup()
    const p = await project(A)
    const input = discord()
    const created = await store.createAlertChannel(A, p.id, input)
    expect(created).toMatchObject({ id: input.id, kind: 'discord', hasSecret: true, enabled: true })
    expect(JSON.stringify(created)).not.toContain('sealed-webhook')
    expect(created!.lastDeliveryAt).toBeNull()
    const mail = await store.createAlertChannel(A, p.id, email())
    expect((await store.listAlertChannels(A, p.id))!.map((c) => c.id)).toEqual([input.id, mail!.id])
    expect(await store.getAlertChannel(A, p.id, input.id)).toEqual(created)

    const updated = await store.updateAlertChannel(A, p.id, input.id, {
      label: 'Renamed',
      enabled: false,
      secret: 'sealed-2',
    })
    expect(updated).toMatchObject({ label: 'Renamed', enabled: false, hasSecret: true })
    const deliverable = await store.getDeliverableAlertChannel(A, p.id, input.id)
    expect(deliverable?.secret).toBe('sealed-2')
    // Disabled channels are not deliverable in bulk.
    expect((await store.listDeliverableAlertChannels(A, p.id)).map((c) => c.id)).toEqual([mail!.id])

    expect(await store.deleteAlertChannel(A, p.id, input.id)).toBe(true)
    expect(await store.deleteAlertChannel(A, p.id, input.id)).toBe(false)
    expect(await store.getAlertChannel(A, p.id, input.id)).toBeNull()
  })

  it('enforces the per-project quota', async () => {
    const { store, A } = setup()
    const p = await project(A)
    for (let i = 0; i < LIMITS.alertChannelsPerProject; i++) {
      await store.createAlertChannel(A, p.id, email())
    }
    await expect(store.createAlertChannel(A, p.id, email())).rejects.toBeInstanceOf(LimitError)
  })

  it('isolates users', async () => {
    const { store, A, B } = setup()
    const p = await project(A)
    const ch = (await store.createAlertChannel(A, p.id, discord()))!
    expect(await store.listAlertChannels(B, p.id)).toBeNull()
    expect(await store.createAlertChannel(B, p.id, email())).toBeNull()
    expect(await store.getAlertChannel(B, p.id, ch.id)).toBeNull()
    expect(await store.getDeliverableAlertChannel(B, p.id, ch.id)).toBeNull()
    expect(await store.listDeliverableAlertChannels(B, p.id)).toEqual([])
    expect(await store.updateAlertChannel(B, p.id, ch.id, { label: 'x' })).toBeNull()
    expect(await store.deleteAlertChannel(B, p.id, ch.id)).toBe(false)
    expect(await store.listOpenIncidents(B, p.id)).toBeNull()
    expect((await store.getAlertChannel(A, p.id, ch.id))!.label).toBe('Ops')
  })

  it('records deliveries without changing updatedAt', async () => {
    const { store, A } = setup()
    const p = await project(A)
    const ch = (await store.createAlertChannel(A, p.id, discord()))!
    await store.recordAlertDelivery(A, p.id, ch.id, false, '2026-12-14T10:00:00.000Z')
    const after = (await store.getAlertChannel(A, p.id, ch.id))!
    expect(after).toMatchObject({
      lastDeliveryOk: false,
      lastDeliveryAt: '2026-12-14T10:00:00.000Z',
    })
    expect(after.updatedAt).toBe(ch.updatedAt)
  })

  const T = (min: number) =>
    new Date(Date.parse('2026-12-14T10:00:00.000Z') + min * 60_000).toISOString()

  it('lists incidents with state filter, ordering and cursor', async () => {
    const { store, A, B, connection } = setup()
    const p = await project(A)
    const ids: string[] = []
    for (let i = 0; i < 4; i++) {
      const c = await connection(A, p.id)
      const t = await store.applyConnectionStatus(A, p.id, c, 'error', T(i), `s${i}`)
      ids.push(t!.incident.id)
      if (i === 1) await store.applyConnectionStatus(A, p.id, c, 'ok', T(10), 'ok')
    }
    const summaries = async (opts: Parameters<Store['listIncidents']>[2]) =>
      (await store.listIncidents(A, p.id, opts))!.map((i) => i.summary)
    expect(await summaries({ state: 'all', limit: 10 })).toEqual(['s3', 's2', 's1', 's0'])
    expect(await summaries({ state: 'open', limit: 10 })).toEqual(['s3', 's2', 's0'])
    expect(await summaries({ state: 'all', limit: 2 })).toEqual(['s3', 's2'])
    expect(
      await summaries({
        state: 'all',
        limit: 2,
        before: { openedAt: T(2), id: '00000000-0000-0000-0000-000000000000' },
      }),
    ).toEqual(['s1', 's0'])
    expect(
      await summaries({
        state: 'all',
        limit: 10,
        before: { openedAt: T(0), id: '00000000-0000-0000-0000-000000000000' },
      }),
    ).toEqual([])
    const open = (await store.listOpenIncidents(A, p.id))!.map((i) => i.summary)
    expect(open).toEqual(['s3', 's2', 's0'])
    expect(await store.listIncidents(B, p.id, { state: 'all', limit: 10 })).toBeNull()
  })

  it('paginates incidents sharing the same opened_at without skipping or repeating', async () => {
    const { store, A, connection } = setup()
    const p = await project(A)
    for (let i = 0; i < 5; i++) {
      const c = await connection(A, p.id)
      await store.applyConnectionStatus(A, p.id, c, 'error', T(0), `s${i}`)
    }
    const seen: string[] = []
    let before: { openedAt: string; id: string } | undefined
    for (;;) {
      const page = (await store.listIncidents(A, p.id, { state: 'all', limit: 2, before }))!
      seen.push(...page.map((i) => i.id))
      const last = page.at(-1)
      if (page.length < 2 || !last) break
      before = { openedAt: last.openedAt, id: last.id }
    }
    expect(seen).toHaveLength(5)
    expect(new Set(seen).size).toBe(5)
    expect([...seen].sort().reverse()).toEqual(seen)
  })

  it('folds check results into status segments', async () => {
    const { store, A, B, connection } = setup()
    const p = await project(A)
    const c1 = await connection(A, p.id)
    const c2 = await connection(A, p.id)
    const put = (c: string, checkId: string, status: 'ok' | 'error' | 'warning', min: number) =>
      store.insertCheckResults(A, p.id, c, [
        { checkId, status, message: `${status}@${min}`, details: null, checkedAt: T(min) },
      ])
    for (const [st, m] of [
      ['ok', 0],
      ['ok', 1],
      ['error', 2],
      ['error', 3],
      ['ok', 4],
    ] as const) {
      await put(c1, 'a', st, m)
    }
    await put(c1, 'b', 'warning', 1)
    await put(c2, 'a', 'ok', 0)
    await put(c1, 'a', 'error', -60) // before the range

    const h = (await store.checkHistory(A, p.id, T(-10)))!
    const find = (c: string, k: string) => h.find((s) => s.connectionId === c && s.checkId === k)
    expect(find(c1, 'a')!.segments).toEqual([
      { status: 'ok', from: T(0), to: T(2), message: 'ok@1' },
      { status: 'error', from: T(2), to: T(4), message: 'error@3' },
      { status: 'ok', from: T(4), to: T(4), message: 'ok@4' },
    ])
    expect(find(c1, 'b')!.segments).toEqual([
      { status: 'warning', from: T(1), to: T(1), message: 'warning@1' },
    ])
    expect(find(c2, 'a')!.segments).toHaveLength(1)
    expect(h).toHaveLength(3)
    expect((await store.checkHistory(A, p.id, T(-120)))!.find((s) => s === find(c1, 'a'))).toBe(
      undefined,
    )
    expect(
      (await store.checkHistory(A, p.id, T(-120)))!
        .find((s) => s.connectionId === c1 && s.checkId === 'a')!
        .segments.map((s) => s.status),
    ).toEqual(['error', 'ok', 'error', 'ok'])
    expect(await store.checkHistory(A, p.id, T(100))).toEqual([])
    expect(await store.checkHistory(B, p.id, T(-10))).toBeNull()
    const pb = await store.createProject(B, 'PB')
    expect(await store.checkHistory(B, pb.id, T(-10))).toEqual([])
    // Deleting the connection drops its history.
    await store.deleteConnection(A, p.id, c2)
    expect((await store.checkHistory(A, p.id, T(-10)))!.some((s) => s.connectionId === c2)).toBe(
      false,
    )
  })

  it('keeps only the most recent segments of a series', async () => {
    const { store, A, connection } = setup()
    const p = await project(A)
    const c = await connection(A, p.id)
    const n = HISTORY_MAX_SEGMENTS + 20
    const rows = Array.from({ length: n }, (_, i) => ({
      checkId: 'a',
      status: i % 2 ? ('ok' as const) : ('error' as const),
      message: `m${i}`,
      details: null,
      checkedAt: T(i),
    }))
    await store.insertCheckResults(A, p.id, c, rows)
    const [s] = (await store.checkHistory(A, p.id, T(-1)))!
    expect(s!.segments).toHaveLength(HISTORY_MAX_SEGMENTS)
    expect(s!.segments[0]!.message).toBe('m20')
    expect(s!.segments.at(-1)!.message).toBe(`m${n - 1}`)
  })

  it('walks the incident state machine', async () => {
    const { store, A, connection } = setup()
    const p = await project(A)
    const c = await connection(A, p.id)
    const apply = (s: 'ok' | 'warning' | 'error', at: string, summary: string = s) =>
      store.applyConnectionStatus(A, p.id, c, s, at, summary)

    expect(await apply('ok', '2026-12-14T10:00:00.000Z')).toBeNull()
    const opened = await apply('warning', '2026-12-14T10:01:00.000Z', 'slow')
    expect(opened).toMatchObject({
      kind: 'opened',
      incident: {
        severity: 'warning',
        summary: 'slow',
        openedAt: '2026-12-14T10:01:00.000Z',
        resolvedAt: null,
      },
    })
    expect(await apply('warning', '2026-12-14T10:02:00.000Z', 'slower')).toBeNull()
    expect((await store.listOpenIncidents(A, p.id))![0]!.summary).toBe('slower')

    const esc = await apply('error', '2026-12-14T10:03:00.000Z', 'down')
    expect(esc).toMatchObject({
      kind: 'escalated',
      previous: 'warning',
      incident: { severity: 'error' },
    })
    expect(esc!.incident.id).toBe(opened!.incident.id)
    expect(await apply('error', '2026-12-14T10:03:30.000Z', 'still down')).toBeNull()
    const down = await apply('warning', '2026-12-14T10:04:00.000Z', 'partial')
    expect(down).toMatchObject({
      kind: 'downgraded',
      previous: 'error',
      incident: { severity: 'warning' },
    })

    const resolved = await apply('ok', '2026-12-14T10:05:00.000Z')
    expect(resolved).toMatchObject({
      kind: 'resolved',
      incident: { id: opened!.incident.id, resolvedAt: '2026-12-14T10:05:00.000Z' },
    })
    expect(await store.listOpenIncidents(A, p.id)).toEqual([])
    expect(await apply('ok', '2026-12-14T10:06:00.000Z')).toBeNull()

    const reopened = await apply('error', '2026-12-14T10:07:00.000Z')
    expect(reopened!.kind).toBe('opened')
    expect(reopened!.incident.id).not.toBe(opened!.incident.id)
    expect(await store.listOpenIncidents(A, p.id)).toHaveLength(1)
  })

  it('returns null for an unknown connection and a foreign user', async () => {
    const { store, A, B, connection } = setup()
    const p = await project(A)
    const c = await connection(A, p.id)
    expect(
      await store.applyConnectionStatus(
        A,
        p.id,
        randomUUID(),
        'error',
        new Date().toISOString(),
        's',
      ),
    ).toBeNull()
    expect(
      await store.applyConnectionStatus(B, p.id, c, 'error', new Date().toISOString(), 's'),
    ).toBeNull()
    expect(await store.listOpenIncidents(A, p.id)).toEqual([])
  })

  it('drops incidents when the connection is deleted', async () => {
    const { store, A, connection } = setup()
    const p = await project(A)
    const c = await connection(A, p.id)
    await store.applyConnectionStatus(A, p.id, c, 'error', '2026-12-14T10:00:00.000Z', 's')
    expect(await store.listOpenIncidents(A, p.id)).toHaveLength(1)
    expect(await store.deleteConnection(A, p.id, c)).toBe(true)
    expect(await store.listOpenIncidents(A, p.id)).toEqual([])
  })
}

describe('memory store alerts', () => {
  const store = createMemoryStore()
  const A = randomUUID()
  const B = randomUUID()
  sharedSuite(() => ({
    store,
    A,
    B,
    connection: async (user, projectId) => {
      const id = randomUUID()
      await store.createConnection(user, projectId, {
        id,
        integrationId: 'stripe',
        label: 'c',
        config: {},
        secrets: null,
      })
      return id
    },
  }))
})

describe.skipIf(!url)('postgres store alerts', () => {
  let sql: Sql
  let store: Store
  const A = randomUUID()
  const B = randomUUID()

  const connection = async (user: string, projectId: string) => {
    const id = randomUUID()
    await store.createConnection(user, projectId, {
      id,
      integrationId: 'stripe',
      label: 'c',
      config: {},
      secrets: null,
    })
    return id
  }

  beforeAll(async () => {
    sql = postgres(url!, { ssl: false, max: 8, onnotice: () => {} })
    store = createPostgresStore(sql)
    try {
      for (const [id, n] of [
        [A, 'a'],
        [B, 'b'],
      ] as const) {
        await sql`insert into auth.users (id, email) values (${id}, ${`pgalerts-${n}-${id}@example.test`})`
      }
    } catch (err) {
      await sql`delete from auth.users where id in (${A}, ${B})`.catch(() => undefined)
      await sql.end({ timeout: 5 })
      throw err
    }
  })

  afterAll(async () => {
    if (!sql) return
    try {
      await sql`delete from auth.users where id in (${A}, ${B})`
    } finally {
      await sql.end({ timeout: 5 })
    }
  })

  sharedSuite(() => ({ store, A, B, connection }))

  it('rejects inconsistent channels at the database level', async () => {
    const p = await store.createProject(A, 'P')
    await expect(
      store.createAlertChannel(A, p.id, discord({ secret: null })),
    ).rejects.toMatchObject({ code: '23514' })
    // An email channel no longer needs (nor stores) a recipient.
    expect(await store.createAlertChannel(A, p.id, email({ config: {} }))).toMatchObject({
      kind: 'email',
    })
    await expect(
      store.createAlertChannel(A, p.id, email({ secret: 'nope' })),
    ).rejects.toMatchObject({ code: '23514' })
  })

  describe('verified account email', () => {
    const asUser = <T>(user: string, fn: (tx: Sql) => Promise<T>): Promise<T> =>
      sql.begin(async (tx) => {
        await tx`set local role switchyard_api`
        await tx`select set_config('switchyard.user_id', ${user}, true)`
        return fn(tx as unknown as Sql)
      }) as Promise<T>

    it('returns null while unconfirmed, then the confirmed address of the current user only', async () => {
      const [rowA] = await sql<{ email: string }[]>`select email from auth.users where id = ${A}`
      const [rowB] = await sql<{ email: string }[]>`select email from auth.users where id = ${B}`
      const emailA = rowA!.email
      const emailB = rowB!.email
      await sql`update auth.users set email_confirmed_at = null where id in (${A}, ${B})`
      expect(await store.getVerifiedAccountEmail(A)).toBeNull()
      expect(await store.getVerifiedAccountEmail(B)).toBeNull()

      await sql`update auth.users set email_confirmed_at = now() where id = ${A}`
      expect(await store.getVerifiedAccountEmail(A)).toBe(emailA)
      // B is still unconfirmed: A's confirmation does not leak to B.
      expect(await store.getVerifiedAccountEmail(B)).toBeNull()

      await sql`update auth.users set email_confirmed_at = now() where id = ${B}`
      expect(await store.getVerifiedAccountEmail(B)).toBe(emailB)
      expect(emailB).not.toBe(emailA)
      await sql`update auth.users set email_confirmed_at = null where id in (${A}, ${B})`
    })

    it('has no parameter to read another user, and returns NULL without a bound user', async () => {
      await sql`update auth.users set email_confirmed_at = now() where id in (${A}, ${B})`
      try {
        const [row] = await asUser(
          A,
          (tx) => tx`select switchyard.current_user_verified_email() as email`,
        )
        const [other] = await sql<{ email: string }[]>`select email from auth.users where id = ${B}`
        expect(row!.email).not.toBe(other!.email)
        const [unbound] = await sql.begin(async (tx) => {
          await tx`set local role switchyard_api`
          return tx`select switchyard.current_user_verified_email() as email`
        })
        expect(unbound!.email).toBeNull()
        // The role still cannot read auth.users directly.
        await expect(asUser(A, (tx) => tx`select email from auth.users`)).rejects.toMatchObject({
          code: '42501',
        })
      } finally {
        await sql`update auth.users set email_confirmed_at = null where id in (${A}, ${B})`
      }
    })

    it('is not executable by anon or authenticated', async () => {
      for (const role of ['anon', 'authenticated']) {
        await expect(
          sql.begin(async (tx) => {
            await tx.unsafe(`set local role ${role}`)
            return tx`select switchyard.current_user_verified_email()`
          }),
        ).rejects.toMatchObject({ code: '42501' })
      }
    })
  })

  it('hides rows from other users through RLS alone', async () => {
    const p = await store.createProject(A, 'P')
    const ch = (await store.createAlertChannel(A, p.id, discord()))!
    const c = await connection(A, p.id)
    await store.applyConnectionStatus(A, p.id, c, 'error', new Date().toISOString(), 's')
    const counts = await sql.begin(async (tx) => {
      await tx`set local role switchyard_api`
      await tx`select set_config('switchyard.user_id', ${B}, true)`
      const [a] =
        await tx`select count(*)::int as n from switchyard.alert_channels where id = ${ch.id}`
      const [i] =
        await tx`select count(*)::int as n from switchyard.incidents where project_id = ${p.id}`
      return [a!.n, i!.n]
    })
    expect(counts).toEqual([0, 0])
  })

  it('never creates two open incidents under concurrency', async () => {
    const p = await store.createProject(A, 'P')
    const c = await connection(A, p.id)
    const statuses = ['warning', 'error', 'warning', 'error', 'warning', 'error'] as const
    const results = await Promise.all(
      statuses.map((s, i) =>
        store.applyConnectionStatus(A, p.id, c, s, new Date(Date.now() + i).toISOString(), s),
      ),
    )
    expect(results.filter((r) => r?.kind === 'opened')).toHaveLength(1)
    const [row] = await sql`
      select count(*)::int as n from switchyard.incidents
      where connection_id = ${c} and resolved_at is null`
    expect(row!.n).toBe(1)
  })
})
