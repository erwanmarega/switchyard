import { useAuth } from '~/composables/useAuth'
import type {
  ApiAlertChannel,
  ApiAlertChannelList,
  ApiCheckHistory,
  ApiCheckResult,
  ApiConnection,
  ApiIncidentList,
  ApiIntegration,
  ApiIssue,
  ApiPath,
  ApiProject,
  CreateAlertChannelBody,
  CreateConnectionBody,
  HistoryRange,
  UpdateAlertChannelBody,
  UpdateConnectionBody,
} from '~/utils/api-types'

export const UNREACHABLE_MESSAGE = 'Le serveur est injoignable.'
export const GENERIC_API_MESSAGE = 'Une erreur est survenue.'

/** A failed API call, normalised: `status` is 0 when the server could not be reached. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues: ApiIssue[] = [],
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** Maps validation issues to `{ field: message }`; with a prefix, only matching paths are kept. */
export function issuesByField(issues: ApiIssue[], prefix = ''): Record<string, string> {
  const out: Record<string, string> = {}
  for (const issue of issues) {
    if (!issue.path.startsWith(prefix)) continue
    const key = issue.path.slice(prefix.length)
    if (key && !(key in out)) out[key] = issue.message
  }
  return out
}

interface FetchErrorLike {
  statusCode?: number
  status?: number
  response?: { status?: number }
  data?: { error?: unknown; issues?: unknown }
}

function toApiError(err: unknown): ApiError {
  const e = (err ?? {}) as FetchErrorLike
  const status = e.statusCode ?? e.status ?? e.response?.status ?? 0
  if (status === 0) return new ApiError(0, UNREACHABLE_MESSAGE)
  // 5xx bodies may come from the proxy or an upstream layer: never display them.
  const message =
    status < 500 && typeof e.data?.error === 'string' && e.data.error
      ? e.data.error
      : GENERIC_API_MESSAGE
  const issues = Array.isArray(e.data?.issues)
    ? (e.data.issues as ApiIssue[]).filter(
        (i) => typeof i?.path === 'string' && typeof i?.message === 'string',
      )
    : []
  return new ApiError(status, message, issues)
}

const seg = encodeURIComponent

/** Thin typed client over `$fetch` for the same-origin `/api/*` proxy. */
export function useApi() {
  const { handleUnauthorized } = useAuth()
  // During SSR the global $fetch does not forward the visitor's cookies, so the proxy would see
  // an anonymous request (401). useRequestFetch forwards them; in the browser it is plain $fetch.
  // Must be resolved here, in the setup context.
  const fetcher = (import.meta.server ? useRequestFetch() : $fetch) as typeof $fetch

  async function request<T>(
    url: string,
    options: { method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: object } = {},
  ): Promise<T> {
    try {
      return await fetcher<T>(url, { ...options, headers: { accept: 'application/json' } })
    } catch (err) {
      handleUnauthorized(err)
      throw toApiError(err)
    }
  }

  const project = (id: string) => `/api/projects/${seg(id)}`
  const connection = (projectId: string, id: string) =>
    `${project(projectId)}/connections/${seg(id)}`
  const alertChannels = (projectId: string) => `${project(projectId)}/alert-channels`
  const alertChannel = (projectId: string, id: string) => `${alertChannels(projectId)}/${seg(id)}`

  return {
    listProjects: async () => (await request<{ projects: ApiProject[] }>('/api/projects')).projects,
    getProject: async (id: string) => (await request<{ project: ApiProject }>(project(id))).project,
    createProject: async (name: string) =>
      (await request<{ project: ApiProject }>('/api/projects', { method: 'POST', body: { name } }))
        .project,
    renameProject: async (id: string, name: string) =>
      (await request<{ project: ApiProject }>(project(id), { method: 'PATCH', body: { name } }))
        .project,
    deleteProject: async (id: string): Promise<void> => {
      await request<void>(project(id), { method: 'DELETE' })
    },
    listConnections: async (projectId: string) =>
      (await request<{ connections: ApiConnection[] }>(`${project(projectId)}/connections`))
        .connections,
    createConnection: async (projectId: string, body: CreateConnectionBody) =>
      (
        await request<{ connection: ApiConnection }>(`${project(projectId)}/connections`, {
          method: 'POST',
          body,
        })
      ).connection,
    updateConnection: async (projectId: string, id: string, body: UpdateConnectionBody) =>
      (
        await request<{ connection: ApiConnection }>(connection(projectId, id), {
          method: 'PATCH',
          body,
        })
      ).connection,
    deleteConnection: async (projectId: string, id: string): Promise<void> => {
      await request<void>(connection(projectId, id), { method: 'DELETE' })
    },
    getPath: async (projectId: string) =>
      (await request<{ path: ApiPath }>(`${project(projectId)}/path`)).path,
    savePath: async (projectId: string, path: ApiPath) =>
      (
        await request<{ path: ApiPath }>(`${project(projectId)}/path`, {
          method: 'PUT',
          body: path,
        })
      ).path,
    listChecks: async (projectId: string) =>
      (await request<{ checks: ApiCheckResult[] }>(`${project(projectId)}/checks`)).checks,
    listIncidents: (
      projectId: string,
      options: { state?: 'open' | 'all'; limit?: number; before?: string } = {},
    ) => {
      const query = new URLSearchParams()
      if (options.state) query.set('state', options.state)
      if (options.limit !== undefined) query.set('limit', String(options.limit))
      if (options.before) query.set('before', options.before)
      const qs = query.toString()
      return request<ApiIncidentList>(`${project(projectId)}/incidents${qs ? `?${qs}` : ''}`)
    },
    checkHistory: (projectId: string, range: HistoryRange) =>
      request<ApiCheckHistory>(
        `${project(projectId)}/checks/history?${new URLSearchParams({ range }).toString()}`,
      ),
    listAlertChannels: (projectId: string) =>
      request<ApiAlertChannelList>(alertChannels(projectId)),
    createAlertChannel: async (projectId: string, body: CreateAlertChannelBody) =>
      (
        await request<{ channel: ApiAlertChannel }>(alertChannels(projectId), {
          method: 'POST',
          body,
        })
      ).channel,
    updateAlertChannel: async (projectId: string, id: string, body: UpdateAlertChannelBody) =>
      (
        await request<{ channel: ApiAlertChannel }>(alertChannel(projectId, id), {
          method: 'PATCH',
          body,
        })
      ).channel,
    deleteAlertChannel: async (projectId: string, id: string): Promise<void> => {
      await request<void>(alertChannel(projectId, id), { method: 'DELETE' })
    },
    testAlertChannel: (projectId: string, id: string) =>
      request<{ ok: true }>(`${alertChannel(projectId, id)}/test`, { method: 'POST' }),
    listIntegrations: async () =>
      (await request<{ integrations: ApiIntegration[] }>('/api/integrations')).integrations,
  }
}
