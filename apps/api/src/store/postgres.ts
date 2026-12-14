import type { Sql, TransactionSql } from 'postgres'
import {
  LIMITS,
  LimitError,
  ValidationError,
  type AlertChannelKind,
  type AlertChannelRecord,
  type CheckResultRecord,
  type CheckStatus,
  HISTORY_MAX_SEGMENTS,
  type HistorySeries,
  type ConnectionRecord,
  type DeliverableAlertChannel,
  type DueConnection,
  type IncidentRecord,
  type IncidentSeverity,
  type IncidentTransition,
  type NewCheckResult,
  type PathEdgeRecord,
  type PathNodeRecord,
  type PathRecord,
  type ProjectRecord,
  type RunnableConnection,
  type SchedulerStore,
  type Store,
} from './types.js'

interface ProjectRow {
  id: string
  name: string
  created_at: Date
  updated_at: Date
}

interface ConnectionRow {
  id: string
  project_id: string
  integration_id: string
  label: string
  config: Record<string, string>
  has_secrets: boolean
  created_at: Date
  updated_at: Date
}

const toProject = (r: ProjectRow): ProjectRecord => ({
  id: r.id,
  name: r.name,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
})

const toConnection = (r: ConnectionRow): ConnectionRecord => ({
  id: r.id,
  projectId: r.project_id,
  integrationId: r.integration_id,
  label: r.label,
  config: r.config,
  hasSecrets: r.has_secrets,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
})

interface CheckResultRow {
  connection_id: string
  check_id: string
  status: CheckStatus
  message: string
  details: Record<string, unknown> | null
  checked_at: Date
}

const toCheckResult = (r: CheckResultRow): CheckResultRecord => ({
  connectionId: r.connection_id,
  checkId: r.check_id,
  status: r.status,
  message: r.message,
  details: r.details,
  checkedAt: r.checked_at.toISOString(),
})

interface AlertChannelRow {
  id: string
  project_id: string
  kind: AlertChannelKind
  label: string
  config: Record<string, string>
  has_secret: boolean
  enabled: boolean
  last_delivery_at: Date | null
  last_delivery_ok: boolean | null
  created_at: Date
  updated_at: Date
}

const toAlertChannel = (r: AlertChannelRow): AlertChannelRecord => ({
  id: r.id,
  projectId: r.project_id,
  kind: r.kind,
  label: r.label,
  config: r.config,
  hasSecret: r.has_secret,
  enabled: r.enabled,
  lastDeliveryAt: r.last_delivery_at ? r.last_delivery_at.toISOString() : null,
  lastDeliveryOk: r.last_delivery_ok,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
})

interface IncidentRow {
  id: string
  project_id: string
  connection_id: string
  severity: IncidentSeverity
  summary: string
  opened_at: Date
  resolved_at: Date | null
}

interface HistoryRow {
  connection_id: string
  check_id: string
  status: CheckStatus
  message: string
  from_at: Date
  to_at: Date
}

const toIncident = (r: IncidentRow): IncidentRecord => ({
  id: r.id,
  projectId: r.project_id,
  connectionId: r.connection_id,
  severity: r.severity,
  summary: r.summary,
  openedAt: r.opened_at.toISOString(),
  resolvedAt: r.resolved_at ? r.resolved_at.toISOString() : null,
})

function assertIntInRange(name: string, value: number, min: number, max: number) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}`)
  }
}

export function createPostgresStore(sql: Sql): Store {
  /**
   * The single entry point for data access: one transaction that drops to the least-privilege
   * role and binds the user id for RLS before any query runs.
   */
  function withUser<T>(userId: string, fn: (tx: TransactionSql) => Promise<T>): Promise<T> {
    return sql.begin(async (tx) => {
      await tx`set local role switchyard_api`
      await tx`select set_config('switchyard.user_id', ${userId}, true)`
      return fn(tx)
    }) as Promise<T>
  }

  /** Locks the project row (serializes quota checks / path replacement). */
  async function lockProject(tx: TransactionSql, userId: string, projectId: string) {
    const rows = await tx`
      select id from switchyard.projects
      where id = ${projectId} and user_id = ${userId}
      for update`
    return rows.length > 0
  }

  async function projectExists(tx: TransactionSql, userId: string, projectId: string) {
    const rows = await tx`
      select id from switchyard.projects where id = ${projectId} and user_id = ${userId}`
    return rows.length > 0
  }

  const selectConnection = (tx: TransactionSql, userId: string, projectId: string, id: string) =>
    tx<ConnectionRow[]>`
      select id, project_id, integration_id, label, config,
        (secrets is not null) as has_secrets, created_at, updated_at
      from switchyard.connections
      where id = ${id} and project_id = ${projectId} and user_id = ${userId}`

  const selectAlertChannel = (tx: TransactionSql, userId: string, projectId: string, id: string) =>
    tx<AlertChannelRow[]>`
      select id, project_id, kind, label, config, (secret is not null) as has_secret, enabled,
        last_delivery_at, last_delivery_ok, created_at, updated_at
      from switchyard.alert_channels
      where id = ${id} and project_id = ${projectId} and user_id = ${userId}`

  const toDeliverable = (r: AlertChannelRow & { secret: string | null }) =>
    ({ ...toAlertChannel(r), secret: r.secret }) satisfies DeliverableAlertChannel

  return {
    listProjects: (userId) =>
      withUser(userId, async (tx) => {
        const rows = await tx<ProjectRow[]>`
          select id, name, created_at, updated_at from switchyard.projects
          where user_id = ${userId}
          order by created_at, id`
        return rows.map(toProject)
      }),

    getProject: (userId, projectId) =>
      withUser(userId, async (tx) => {
        const rows = await tx<ProjectRow[]>`
          select id, name, created_at, updated_at from switchyard.projects
          where id = ${projectId} and user_id = ${userId}`
        return rows[0] ? toProject(rows[0]) : null
      }),

    createProject: (userId, name) =>
      withUser(userId, async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtextextended(${`projects:${userId}`}, 0))`
        const [count] = await tx<{ n: number }[]>`
          select count(*)::int as n from switchyard.projects where user_id = ${userId}`
        if (count!.n >= LIMITS.projectsPerUser) {
          throw new LimitError(`Limite de ${LIMITS.projectsPerUser} projets atteinte.`)
        }
        const rows = await tx<ProjectRow[]>`
          insert into switchyard.projects (user_id, name) values (${userId}, ${name})
          returning id, name, created_at, updated_at`
        return toProject(rows[0]!)
      }),

    updateProject: (userId, projectId, name) =>
      withUser(userId, async (tx) => {
        const rows = await tx<ProjectRow[]>`
          update switchyard.projects set name = ${name}
          where id = ${projectId} and user_id = ${userId}
          returning id, name, created_at, updated_at`
        return rows[0] ? toProject(rows[0]) : null
      }),

    deleteProject: (userId, projectId) =>
      withUser(userId, async (tx) => {
        const rows = await tx`
          delete from switchyard.projects
          where id = ${projectId} and user_id = ${userId}
          returning id`
        return rows.length > 0
      }),

    listConnections: (userId, projectId) =>
      withUser(userId, async (tx) => {
        if (!(await projectExists(tx, userId, projectId))) return null
        const rows = await tx<ConnectionRow[]>`
          select id, project_id, integration_id, label, config,
            (secrets is not null) as has_secrets, created_at, updated_at
          from switchyard.connections
          where project_id = ${projectId} and user_id = ${userId}
          order by created_at, id`
        return rows.map(toConnection)
      }),

    getConnection: (userId, projectId, connectionId) =>
      withUser(userId, async (tx) => {
        const rows = await selectConnection(tx, userId, projectId, connectionId)
        return rows[0] ? toConnection(rows[0]) : null
      }),

    createConnection: (userId, projectId, input) =>
      withUser(userId, async (tx) => {
        if (!(await lockProject(tx, userId, projectId))) return null
        const [count] = await tx<{ n: number }[]>`
          select count(*)::int as n from switchyard.connections
          where project_id = ${projectId} and user_id = ${userId}`
        if (count!.n >= LIMITS.connectionsPerProject) {
          throw new LimitError(`Limite de ${LIMITS.connectionsPerProject} connexions atteinte.`)
        }
        const rows = await tx<ConnectionRow[]>`
          insert into switchyard.connections
            (id, user_id, project_id, integration_id, label, config, secrets)
          values (${input.id}, ${userId}, ${projectId}, ${input.integrationId}, ${input.label},
            ${tx.json(input.config)}, ${input.secrets})
          returning id, project_id, integration_id, label, config,
            (secrets is not null) as has_secrets, created_at, updated_at`
        return toConnection(rows[0]!)
      }),

    updateConnection: (userId, projectId, connectionId, patch) =>
      withUser(userId, async (tx) => {
        if ((await selectConnection(tx, userId, projectId, connectionId)).length === 0) return null
        if (patch.label !== undefined) {
          await tx`
            update switchyard.connections set label = ${patch.label}
            where id = ${connectionId} and project_id = ${projectId} and user_id = ${userId}`
        }
        if (patch.credentials) {
          await tx`
            update switchyard.connections
            set config = ${tx.json(patch.credentials.config)}, secrets = ${patch.credentials.secrets},
              next_check_at = now()
            where id = ${connectionId} and project_id = ${projectId} and user_id = ${userId}`
          // Results computed with the old credentials must not outlive them.
          await tx`
            delete from switchyard.check_results
            where connection_id = ${connectionId} and project_id = ${projectId}
              and user_id = ${userId}`
        }
        const rows = await selectConnection(tx, userId, projectId, connectionId)
        return rows[0] ? toConnection(rows[0]) : null
      }),

    deleteConnection: (userId, projectId, connectionId) =>
      withUser(userId, async (tx) => {
        // Serializes with replacePath, which checks connections before inserting nodes.
        if (!(await lockProject(tx, userId, projectId))) return false
        const rows = await tx`
          delete from switchyard.connections
          where id = ${connectionId} and project_id = ${projectId} and user_id = ${userId}
          returning id`
        return rows.length > 0
      }),

    getConnectionSecrets: (userId, projectId, connectionId) =>
      withUser(userId, async (tx) => {
        const rows = await tx<{ secrets: string | null }[]>`
          select secrets from switchyard.connections
          where id = ${connectionId} and project_id = ${projectId} and user_id = ${userId}`
        return rows[0]?.secrets ?? null
      }),

    getConnectionForRun: (userId, projectId, connectionId) =>
      withUser(userId, async (tx) => {
        const rows = await tx<
          {
            id: string
            project_id: string
            integration_id: string
            config: Record<string, string>
            secrets: string | null
          }[]
        >`
          select id, project_id, integration_id, config, secrets
          from switchyard.connections
          where id = ${connectionId} and project_id = ${projectId} and user_id = ${userId}`
        const r = rows[0]
        if (!r) return null
        return {
          id: r.id,
          projectId: r.project_id,
          integrationId: r.integration_id,
          config: r.config,
          secrets: r.secrets,
        } satisfies RunnableConnection
      }),

    insertCheckResults: async (userId, projectId, connectionId, results, expected) => {
      try {
        return await withUser(userId, async (tx) => {
          // `for share` blocks a concurrent credential update until this insert commits.
          const current = expected
            ? await tx`
                select 1 from switchyard.connections
                where id = ${connectionId} and project_id = ${projectId} and user_id = ${userId}
                  and secrets is not distinct from ${expected.secrets}
                  and config = ${tx.json(expected.config)}
                for share`
            : await tx`
                select 1 from switchyard.connections
                where id = ${connectionId} and project_id = ${projectId} and user_id = ${userId}
                for share`
          if (current.length === 0) return false
          if (results.length > 0) {
            const rows = results.map((r: NewCheckResult) => ({
              user_id: userId,
              project_id: projectId,
              connection_id: connectionId,
              check_id: r.checkId,
              status: r.status,
              message: r.message,
              details: r.details === null ? null : tx.json(r.details as never),
              checked_at: r.checkedAt,
            }))
            await tx`insert into switchyard.check_results ${tx(rows)}`
          }
          return true
        })
      } catch (err) {
        // Connection deleted concurrently between the check and the insert.
        if ((err as { code?: string }).code === '23503') return false
        throw err
      }
    },

    latestCheckResults: (userId, projectId) =>
      withUser(userId, async (tx) => {
        if (!(await projectExists(tx, userId, projectId))) return null
        const rows = await tx<CheckResultRow[]>`
          select distinct on (connection_id, check_id)
            connection_id, check_id, status, message, details, checked_at
          from switchyard.check_results
          where project_id = ${projectId} and user_id = ${userId}
          order by connection_id, check_id, checked_at desc, id desc`
        return rows.map(toCheckResult)
      }),

    getPath: (userId, projectId) =>
      withUser(userId, async (tx) => {
        if (!(await projectExists(tx, userId, projectId))) return null
        const nodes = await tx<
          { id: string; integration_id: string; label: string; connection_id: string | null }[]
        >`
          select id, integration_id, label, connection_id from switchyard.path_nodes
          where project_id = ${projectId} and user_id = ${userId}
          order by id`
        const edges = await tx<
          { id: string; from_node: string; to_node: string; label: string | null }[]
        >`
          select id, from_node, to_node, label from switchyard.path_edges
          where project_id = ${projectId} and user_id = ${userId}
          order by id`
        return {
          nodes: nodes.map((n): PathNodeRecord => ({
            id: n.id,
            integrationId: n.integration_id,
            label: n.label,
            connectionId: n.connection_id,
          })),
          edges: edges.map((e): PathEdgeRecord => {
            const edge: PathEdgeRecord = { id: e.id, from: e.from_node, to: e.to_node }
            if (e.label !== null) edge.label = e.label
            return edge
          }),
        } satisfies PathRecord
      }),

    replacePath: (userId, projectId, path) =>
      withUser(userId, async (tx) => {
        if (!(await lockProject(tx, userId, projectId))) return false

        const connections = await tx<{ id: string; integration_id: string }[]>`
          select id, integration_id from switchyard.connections
          where project_id = ${projectId} and user_id = ${userId}`
        const byId = new Map(connections.map((c) => [c.id, c.integration_id]))
        path.nodes.forEach((node, i) => {
          if (node.connectionId === null) return
          const integrationId = byId.get(node.connectionId)
          if (integrationId === undefined) {
            throw new ValidationError(`nodes.${i}.connectionId`, 'Connexion introuvable.')
          }
          if (integrationId !== node.integrationId) {
            throw new ValidationError(
              `nodes.${i}.connectionId`,
              "La connexion ne correspond pas à l'intégration du nœud.",
            )
          }
        })

        await tx`
          delete from switchyard.path_edges
          where project_id = ${projectId} and user_id = ${userId}`
        await tx`
          delete from switchyard.path_nodes
          where project_id = ${projectId} and user_id = ${userId}`
        if (path.nodes.length > 0) {
          const rows = path.nodes.map((n) => ({
            project_id: projectId,
            id: n.id,
            user_id: userId,
            connection_id: n.connectionId,
            integration_id: n.integrationId,
            label: n.label,
          }))
          await tx`insert into switchyard.path_nodes ${tx(rows)}`
        }
        if (path.edges.length > 0) {
          const rows = path.edges.map((e) => ({
            project_id: projectId,
            id: e.id,
            user_id: userId,
            from_node: e.from,
            to_node: e.to,
            label: e.label ?? null,
          }))
          await tx`insert into switchyard.path_edges ${tx(rows)}`
        }
        return true
      }),

    listAlertChannels: (userId, projectId) =>
      withUser(userId, async (tx) => {
        if (!(await projectExists(tx, userId, projectId))) return null
        const rows = await tx<AlertChannelRow[]>`
          select id, project_id, kind, label, config, (secret is not null) as has_secret, enabled,
            last_delivery_at, last_delivery_ok, created_at, updated_at
          from switchyard.alert_channels
          where project_id = ${projectId} and user_id = ${userId}
          order by created_at, id`
        return rows.map(toAlertChannel)
      }),

    getVerifiedAccountEmail: (userId) =>
      withUser(userId, async (tx) => {
        const [row] = await tx<{ email: string | null }[]>`
          select switchyard.current_user_verified_email() as email`
        return row?.email ?? null
      }),

    getAlertChannel: (userId, projectId, channelId) =>
      withUser(userId, async (tx) => {
        const rows = await selectAlertChannel(tx, userId, projectId, channelId)
        return rows[0] ? toAlertChannel(rows[0]) : null
      }),

    createAlertChannel: (userId, projectId, input) =>
      withUser(userId, async (tx) => {
        if (!(await lockProject(tx, userId, projectId))) return null
        const [count] = await tx<{ n: number }[]>`
          select count(*)::int as n from switchyard.alert_channels
          where project_id = ${projectId} and user_id = ${userId}`
        if (count!.n >= LIMITS.alertChannelsPerProject) {
          throw new LimitError(
            `Limite de ${LIMITS.alertChannelsPerProject} canaux d'alerte atteinte.`,
          )
        }
        const rows = await tx<AlertChannelRow[]>`
          insert into switchyard.alert_channels
            (id, user_id, project_id, kind, label, config, secret, enabled)
          values (${input.id}, ${userId}, ${projectId}, ${input.kind}, ${input.label},
            ${tx.json(input.config)}, ${input.secret}, ${input.enabled})
          returning id, project_id, kind, label, config, (secret is not null) as has_secret,
            enabled, last_delivery_at, last_delivery_ok, created_at, updated_at`
        return toAlertChannel(rows[0]!)
      }),

    updateAlertChannel: (userId, projectId, channelId, patch) =>
      withUser(userId, async (tx) => {
        if ((await selectAlertChannel(tx, userId, projectId, channelId)).length === 0) return null
        if (patch.label !== undefined) {
          await tx`
            update switchyard.alert_channels set label = ${patch.label}
            where id = ${channelId} and project_id = ${projectId} and user_id = ${userId}`
        }
        if (patch.enabled !== undefined) {
          await tx`
            update switchyard.alert_channels set enabled = ${patch.enabled}
            where id = ${channelId} and project_id = ${projectId} and user_id = ${userId}`
        }
        if (patch.secret !== undefined) {
          await tx`
            update switchyard.alert_channels set secret = ${patch.secret}
            where id = ${channelId} and project_id = ${projectId} and user_id = ${userId}`
        }
        const rows = await selectAlertChannel(tx, userId, projectId, channelId)
        return rows[0] ? toAlertChannel(rows[0]) : null
      }),

    deleteAlertChannel: (userId, projectId, channelId) =>
      withUser(userId, async (tx) => {
        const rows = await tx`
          delete from switchyard.alert_channels
          where id = ${channelId} and project_id = ${projectId} and user_id = ${userId}
          returning id`
        return rows.length > 0
      }),

    listDeliverableAlertChannels: (userId, projectId) =>
      withUser(userId, async (tx) => {
        const rows = await tx<(AlertChannelRow & { secret: string | null })[]>`
          select id, project_id, kind, label, config, secret, (secret is not null) as has_secret,
            enabled, last_delivery_at, last_delivery_ok, created_at, updated_at
          from switchyard.alert_channels
          where project_id = ${projectId} and user_id = ${userId} and enabled
          order by created_at, id`
        return rows.map(toDeliverable)
      }),

    getDeliverableAlertChannel: (userId, projectId, channelId) =>
      withUser(userId, async (tx) => {
        const rows = await tx<(AlertChannelRow & { secret: string | null })[]>`
          select id, project_id, kind, label, config, secret, (secret is not null) as has_secret,
            enabled, last_delivery_at, last_delivery_ok, created_at, updated_at
          from switchyard.alert_channels
          where id = ${channelId} and project_id = ${projectId} and user_id = ${userId}`
        return rows[0] ? toDeliverable(rows[0]) : null
      }),

    recordAlertDelivery: (userId, projectId, channelId, ok, at) =>
      withUser(userId, async (tx) => {
        await tx`
          update switchyard.alert_channels
          set last_delivery_at = ${at}, last_delivery_ok = ${ok}
          where id = ${channelId} and project_id = ${projectId} and user_id = ${userId}`
      }),

    applyConnectionStatus: async (userId, projectId, connectionId, status, at, summary) => {
      try {
        return await withUser(userId, async (tx): Promise<IncidentTransition | null> => {
          // Locking the connection row serializes concurrent transitions for it (and, unlike
          // `for update`, does not conflict with the FK checks of inserts referencing it).
          const conn = await tx`
            select 1 from switchyard.connections
            where id = ${connectionId} and project_id = ${projectId} and user_id = ${userId}
            for no key update`
          if (conn.length === 0) return null

          const [open] = await tx<IncidentRow[]>`
            select id, project_id, connection_id, severity, summary, opened_at, resolved_at
            from switchyard.incidents
            where connection_id = ${connectionId} and project_id = ${projectId}
              and user_id = ${userId} and resolved_at is null
            for update`

          if (status === 'ok') {
            if (!open) return null
            const [row] = await tx<IncidentRow[]>`
              update switchyard.incidents set resolved_at = ${at}
              where id = ${open.id} and user_id = ${userId}
              returning id, project_id, connection_id, severity, summary, opened_at, resolved_at`
            return { kind: 'resolved', incident: toIncident(row!) }
          }

          if (!open) {
            const [row] = await tx<IncidentRow[]>`
              insert into switchyard.incidents
                (user_id, project_id, connection_id, severity, summary, opened_at)
              values (${userId}, ${projectId}, ${connectionId}, ${status}, ${summary}, ${at})
              returning id, project_id, connection_id, severity, summary, opened_at, resolved_at`
            return { kind: 'opened', incident: toIncident(row!) }
          }

          const [row] = await tx<IncidentRow[]>`
            update switchyard.incidents set severity = ${status}, summary = ${summary}
            where id = ${open.id} and user_id = ${userId}
            returning id, project_id, connection_id, severity, summary, opened_at, resolved_at`
          const incident = toIncident(row!)
          if (open.severity === status) return null
          return open.severity === 'warning'
            ? { kind: 'escalated', incident, previous: open.severity }
            : { kind: 'downgraded', incident, previous: open.severity }
        })
      } catch (err) {
        // Connection deleted concurrently between the lock and the insert.
        if ((err as { code?: string }).code === '23503') return null
        throw err
      }
    },

    listOpenIncidents: (userId, projectId) =>
      withUser(userId, async (tx) => {
        if (!(await projectExists(tx, userId, projectId))) return null
        const rows = await tx<IncidentRow[]>`
          select id, project_id, connection_id, severity, summary, opened_at, resolved_at
          from switchyard.incidents
          where project_id = ${projectId} and user_id = ${userId} and resolved_at is null
          order by opened_at desc, id`
        return rows.map(toIncident)
      }),

    listIncidents: (userId, projectId, opts) =>
      withUser(userId, async (tx) => {
        if (!(await projectExists(tx, userId, projectId))) return null
        assertIntInRange('limit', opts.limit, 1, 1000)
        const openOnly = opts.state === 'open'
        const before = opts.before ? new Date(opts.before.openedAt) : null
        const beforeId = opts.before?.id ?? '00000000-0000-0000-0000-000000000000'
        const rows = await tx<IncidentRow[]>`
          select id, project_id, connection_id, severity, summary, opened_at, resolved_at
          from switchyard.incidents
          where project_id = ${projectId} and user_id = ${userId}
            and (${!openOnly} or resolved_at is null)
            and (${before === null} or (opened_at, id) < (${before ?? new Date(0)}, ${beforeId}::uuid))
          order by opened_at desc, id desc
          limit ${opts.limit}`
        return rows.map(toIncident)
      }),

    checkHistory: (userId, projectId, fromIso) =>
      withUser(userId, async (tx) => {
        if (!(await projectExists(tx, userId, projectId))) return null
        const rows = await tx<HistoryRow[]>`
          with ordered as (
            select cr.connection_id, cr.check_id, cr.status, cr.message, cr.checked_at, cr.id,
              lag(cr.status) over w as prev_status
            from switchyard.check_results cr
            join switchyard.connections c
              on c.id = cr.connection_id and c.project_id = cr.project_id
            where cr.project_id = ${projectId} and cr.user_id = ${userId}
              and cr.checked_at >= ${new Date(fromIso)}
            window w as (partition by cr.connection_id, cr.check_id order by cr.checked_at, cr.id)
          ), marked as (
            select *,
              sum(case when status = prev_status then 0 else 1 end)
                over (partition by connection_id, check_id order by checked_at, id) as grp
            from ordered
          ), runs as (
            select connection_id, check_id, grp, status,
              min(checked_at) as from_at, max(checked_at) as last_at,
              (array_agg(message order by checked_at desc, id desc))[1] as message
            from marked
            group by connection_id, check_id, grp, status
          ), spans as (
            select connection_id, check_id, status, message, from_at,
              coalesce(lead(from_at) over s, last_at) as to_at,
              row_number() over (partition by connection_id, check_id order by from_at desc) as rn
            from runs
            window s as (partition by connection_id, check_id order by from_at)
          )
          select connection_id, check_id, status, message, from_at, to_at
          from spans
          where rn <= ${HISTORY_MAX_SEGMENTS}
          order by connection_id, check_id, from_at`
        const series: HistorySeries[] = []
        for (const r of rows) {
          let cur = series[series.length - 1]
          if (!cur || cur.connectionId !== r.connection_id || cur.checkId !== r.check_id) {
            cur = { connectionId: r.connection_id, checkId: r.check_id, segments: [] }
            series.push(cur)
          }
          cur.segments.push({
            status: r.status,
            from: r.from_at.toISOString(),
            to: r.to_at.toISOString(),
            message: r.message,
          })
        }
        return series
      }),
  }
}

/**
 * System-level store for the check scheduler. It runs as `switchyard_scheduler` (no table
 * privileges) WITHOUT a user id and only calls the SECURITY DEFINER functions, which return ids /
 * a count and nothing else. Invalid arguments reject (never throw synchronously).
 */
export function createPostgresSchedulerStore(sql: Sql): SchedulerStore {
  function asScheduler<T>(fn: (tx: TransactionSql) => Promise<T>): Promise<T> {
    return sql.begin(async (tx) => {
      await tx`set local role switchyard_scheduler`
      return fn(tx)
    }) as Promise<T>
  }

  return {
    claimDueConnections: async (limit, intervalSeconds, perUser) => {
      assertIntInRange('limit', limit, 1, 100)
      assertIntInRange('intervalSeconds', intervalSeconds, 60, 86400)
      assertIntInRange('perUser', perUser, 1, 100)
      return asScheduler(async (tx) => {
        const rows = await tx<{ user_id: string; project_id: string; connection_id: string }[]>`
          select * from switchyard.claim_due_connections(${limit}, ${intervalSeconds}, ${perUser})`
        return rows.map((r): DueConnection => ({
          userId: r.user_id,
          projectId: r.project_id,
          connectionId: r.connection_id,
        }))
      })
    },

    pruneCheckResults: async (olderThanDays) => {
      assertIntInRange('olderThanDays', olderThanDays, 1, 3650)
      return asScheduler(async (tx) => {
        const [row] = await tx<{ n: number }[]>`
          select switchyard.prune_check_results(${olderThanDays}) as n`
        return row!.n
      })
    },
  }
}
