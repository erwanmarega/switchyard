import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const handleUnauthorized = vi.fn()
vi.mock('~/composables/useAuth', () => ({ useAuth: () => ({ handleUnauthorized }) }))

import { ApiError, issuesByField, useApi } from '~/composables/useApi'

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  handleUnauthorized.mockReset()
  vi.stubGlobal('$fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const fail = async (p: Promise<unknown>): Promise<ApiError> => {
  try {
    await p
  } catch (e) {
    return e as ApiError
  }
  throw new Error('expected rejection')
}

describe('useApi requests', () => {
  it('lists projects', async () => {
    fetchMock.mockResolvedValue({ projects: [{ id: 'p' }] })
    expect(await useApi().listProjects()).toEqual([{ id: 'p' }])
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/projects')
    expect(fetchMock.mock.calls[0]![1].method).toBeUndefined()
  })

  it('gets a single project', async () => {
    fetchMock.mockResolvedValue({ project: { id: 'a/b' } })
    expect(await useApi().getProject('a/b')).toEqual({ id: 'a/b' })
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/projects/a%2Fb')
  })

  it('creates and renames projects with JSON bodies', async () => {
    fetchMock.mockResolvedValue({ project: { id: 'p', name: 'A' } })
    const api = useApi()
    expect(await api.createProject('A')).toEqual({ id: 'p', name: 'A' })
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects',
      expect.objectContaining({ method: 'POST', body: { name: 'A' } }),
    )
    await api.renameProject('p', 'B')
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p',
      expect.objectContaining({ method: 'PATCH', body: { name: 'B' } }),
    )
  })

  it('deletes with DELETE and resolves to nothing', async () => {
    fetchMock.mockResolvedValue(undefined)
    expect(await useApi().deleteProject('p')).toBeUndefined()
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p',
      expect.objectContaining({ method: 'DELETE' }),
    )
  })

  it('encodes path segments', async () => {
    fetchMock.mockResolvedValue({ connections: [] })
    await useApi().listConnections('a/b ?')
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/projects/a%2Fb%20%3F/connections')
    fetchMock.mockResolvedValue(undefined)
    await useApi().deleteConnection('p', '../x')
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/projects/p/connections/..%2Fx')
  })

  it('creates, updates connections', async () => {
    fetchMock.mockResolvedValue({ connection: { id: 'c' } })
    const api = useApi()
    const body = { integrationId: 'vercel', label: 'prod', credentials: { token: 't' } }
    expect(await api.createConnection('p', body)).toEqual({ id: 'c' })
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p/connections',
      expect.objectContaining({ method: 'POST', body }),
    )
    await api.updateConnection('p', 'c', { label: 'x' })
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p/connections/c',
      expect.objectContaining({ method: 'PATCH', body: { label: 'x' } }),
    )
  })

  it('manages alert channels', async () => {
    const api = useApi()
    const list = { channels: [], emailAvailable: true, accountEmail: 'a@b.c', emailVerified: true }
    fetchMock.mockResolvedValue(list)
    expect(await api.listAlertChannels('a/b')).toEqual(list)
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/projects/a%2Fb/alert-channels')
    fetchMock.mockResolvedValue({ channel: { id: 'x' } })
    const body = { kind: 'email' as const, label: 'Moi' }
    expect(await api.createAlertChannel('p', body)).toEqual({ id: 'x' })
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p/alert-channels',
      expect.objectContaining({ method: 'POST', body }),
    )
    await api.updateAlertChannel('p', '../c', { enabled: false })
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p/alert-channels/..%2Fc',
      expect.objectContaining({ method: 'PATCH', body: { enabled: false } }),
    )
    fetchMock.mockResolvedValue(undefined)
    expect(await api.deleteAlertChannel('p', 'c')).toBeUndefined()
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p/alert-channels/c',
      expect.objectContaining({ method: 'DELETE' }),
    )
    fetchMock.mockResolvedValue({ ok: true })
    expect(await api.testAlertChannel('p', 'c')).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p/alert-channels/c/test',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('gets and saves the path, lists checks and integrations', async () => {
    const api = useApi()
    const path = { nodes: [], edges: [] }
    fetchMock.mockResolvedValue({ path })
    expect(await api.getPath('p')).toEqual(path)
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/projects/p/path')
    await api.savePath('p', path)
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/projects/p/path',
      expect.objectContaining({ method: 'PUT', body: path }),
    )
    fetchMock.mockResolvedValue({ checks: [1] })
    expect(await api.listChecks('p')).toEqual([1])
    expect(fetchMock.mock.calls[2]![0]).toBe('/api/projects/p/checks')
    fetchMock.mockResolvedValue({ integrations: [2] })
    expect(await api.listIntegrations()).toEqual([2])
    expect(fetchMock.mock.calls[3]![0]).toBe('/api/integrations')
  })
})

describe('useApi errors', () => {
  it('calls handleUnauthorized on 401 and still throws', async () => {
    const err = { statusCode: 401, data: { error: 'Non authentifié.' } }
    fetchMock.mockRejectedValue(err)
    const e = await fail(useApi().listProjects())
    expect(handleUnauthorized).toHaveBeenCalledWith(err)
    expect(e).toBeInstanceOf(ApiError)
    expect(e.status).toBe(401)
  })

  it('does not call handleUnauthorized for other statuses', async () => {
    fetchMock.mockRejectedValue({ statusCode: 404, data: { error: 'Introuvable.' } })
    const e = await fail(useApi().getPath('p'))
    expect(e.message).toBe('Introuvable.')
    expect(e.status).toBe(404)
    expect(e.issues).toEqual([])
    expect(handleUnauthorized).toHaveBeenCalledTimes(1)
    expect(handleUnauthorized.mock.calls[0]![0]).toMatchObject({ statusCode: 404 })
  })

  it('keeps validation issues', async () => {
    const issues = [{ path: 'credentials.token', message: 'Requis.' }]
    fetchMock.mockRejectedValue({ statusCode: 400, data: { error: 'Invalide.', issues } })
    const e = await fail(useApi().createProject(''))
    expect(e.status).toBe(400)
    expect(e.issues).toEqual(issues)
  })

  it('falls back to a generic message without a body', async () => {
    fetchMock.mockRejectedValue({ statusCode: 500 })
    const e = await fail(useApi().listProjects())
    expect(e.message).toBe('Une erreur est survenue.')
  })

  it('lists incidents with an encoded id and a query string', async () => {
    fetchMock.mockResolvedValue({ incidents: [], nextBefore: null })
    const api = useApi()
    await api.listIncidents('a/b')
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/projects/a%2Fb/incidents')
    await api.listIncidents('p', { state: 'all', limit: 20, before: '2026-01-01T10:00:00.000Z' })
    expect(fetchMock.mock.calls[1]![0]).toBe(
      '/api/projects/p/incidents?state=all&limit=20&before=2026-01-01T10%3A00%3A00.000Z',
    )
    await api.listIncidents('p', { state: 'open' })
    expect(fetchMock.mock.calls[2]![0]).toBe('/api/projects/p/incidents?state=open')
  })

  it('fetches the check history for a range', async () => {
    fetchMock.mockResolvedValue({ from: 'a', to: 'b', series: [] })
    expect(await useApi().checkHistory('a/b', '7d')).toEqual({ from: 'a', to: 'b', series: [] })
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/projects/a%2Fb/checks/history?range=7d')
  })

  it('reports an unreachable server on network failure', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const e = await fail(useApi().listProjects())
    expect(e.status).toBe(0)
    expect(e.message).toBe('Le serveur est injoignable.')
  })
})

describe('issuesByField', () => {
  const issues = [
    { path: 'credentials.token', message: 'Requis.' },
    { path: 'credentials.token', message: 'Autre.' },
    { path: 'label', message: 'Trop long.' },
  ]
  it('strips the prefix and keeps only matching paths', () => {
    expect(issuesByField(issues, 'credentials.')).toEqual({ token: 'Requis.' })
  })
  it('keeps every path without prefix', () => {
    expect(issuesByField(issues)).toEqual({ 'credentials.token': 'Requis.', label: 'Trop long.' })
  })
})
