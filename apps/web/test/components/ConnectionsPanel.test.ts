// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ConnectionsPanel from '~/components/dashboard/ConnectionsPanel.vue'
import type { ApiCheckResult, ApiConnection, ApiIntegration } from '~/utils/api-types'

const api = vi.hoisted(() => ({
  createConnection: vi.fn(),
  updateConnection: vi.fn(),
  deleteConnection: vi.fn(),
}))

vi.mock('~/composables/useApi', async () => {
  const actual =
    await vi.importActual<typeof import('~/composables/useApi')>('~/composables/useApi')
  return { ...actual, useApi: () => api }
})

const { ApiError } = await import('~/composables/useApi')

const integrations: ApiIntegration[] = [
  {
    id: 'vercel',
    name: 'Vercel',
    checks: [],
    credentialsSchema: [
      { key: 'token', label: 'Token', secret: true, optional: false, pattern: null },
      { key: 'teamId', label: 'Team', secret: false, optional: true, pattern: null },
    ],
  },
]

const connections: ApiConnection[] = [
  {
    id: 'c1',
    projectId: 'p1',
    integrationId: 'vercel',
    label: 'Prod',
    config: { teamId: 'team_abc' },
    secretFields: ['token'],
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'c2',
    projectId: 'p1',
    integrationId: 'vercel',
    label: 'Staging',
    config: {},
    secretFields: ['token'],
    createdAt: '',
    updatedAt: '',
  },
]

const check = (connectionId: string, status: ApiCheckResult['status']): ApiCheckResult => ({
  connectionId,
  checkId: status,
  status,
  message: '',
  checkedAt: '2026-01-01T00:00:00Z',
})

const mountPanel = (over: Record<string, unknown> = {}) =>
  mount(ConnectionsPanel, {
    global: { stubs: { PixelIcon: true } },
    props: {
      projectId: 'p1',
      connections,
      integrations,
      checks: [check('c1', 'ok'), check('c1', 'error')],
      ...over,
    },
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ConnectionsPanel', () => {
  it('lists connections with worst status, config and masked secrets', () => {
    const w = mountPanel()
    const first = w.get('[data-test="connection-c1"]')
    expect(first.text()).toContain('Prod')
    expect(first.text()).toContain('Vercel')
    expect(first.get('[data-test="status"]').text()).toBe('Bloqué')
    expect(first.text()).toContain('team_abc')
    expect(first.text()).toContain('•••• (enregistré)')
    expect(w.get('[data-test="connection-c2"] [data-test="status"]').text()).toContain('En attente')
  })

  it('shows a loader only for connections without results', () => {
    const w = mountPanel()
    expect(w.find('[data-test="connection-c1"] [data-test="status-loader"]').exists()).toBe(false)
    const loader = w.get('[data-test="connection-c2"] [data-test="status-loader"]')
    expect(loader.attributes('aria-hidden')).toBe('true')
  })

  it('disables adding with a hint when no integration exists', () => {
    const w = mountPanel({ integrations: [] })
    expect(w.get('[data-test="add"]').attributes('disabled')).toBeDefined()
    expect(w.find('[data-test="no-integrations"]').exists()).toBe(true)
  })

  it('creates a connection and emits changed', async () => {
    api.createConnection.mockResolvedValue({})
    const w = mountPanel()
    await w.get('[data-test="add"]').trigger('click')
    await w.get('input[name="label"]').setValue('New')
    await w.get('input[name="token"]').setValue('secret-value')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.createConnection).toHaveBeenCalledWith('p1', {
      integrationId: 'vercel',
      label: 'New',
      credentials: { token: 'secret-value' },
    })
    expect(w.emitted('changed')).toHaveLength(1)
    expect(w.find('form').exists()).toBe(false)
  })

  it('maps API issues onto fields and shows the message', async () => {
    api.createConnection.mockRejectedValue(
      new ApiError(400, 'Requête invalide.', [
        { path: 'credentials.token', message: 'Token refusé.' },
        { path: 'label', message: 'Nom invalide.' },
      ]),
    )
    const w = mountPanel()
    await w.get('[data-test="add"]').trigger('click')
    await w.get('input[name="label"]').setValue('New')
    await w.get('input[name="token"]').setValue('x')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.text()).toContain('Token refusé.')
    expect(w.text()).toContain('Nom invalide.')
    expect(w.get('[role="alert"]').text()).toBe('Requête invalide.')
    expect(w.emitted('changed')).toBeUndefined()
  })

  it('shows a 409 message', async () => {
    api.createConnection.mockRejectedValue(new ApiError(409, 'Cette connexion existe déjà.'))
    const w = mountPanel()
    await w.get('[data-test="add"]').trigger('click')
    await w.get('input[name="label"]').setValue('Prod')
    await w.get('input[name="token"]').setValue('x')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[role="alert"]').text()).toBe('Cette connexion existe déjà.')
  })

  it('renames a connection', async () => {
    api.updateConnection.mockResolvedValue({})
    const w = mountPanel()
    await w.get('[data-test="connection-c1"] [data-test="rename"]').trigger('click')
    await w.get('input[name="label"]').setValue('Production')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.updateConnection).toHaveBeenCalledWith('p1', 'c1', { label: 'Production' })
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('replaces credentials with empty secret inputs', async () => {
    api.updateConnection.mockResolvedValue({})
    const w = mountPanel()
    await w.get('[data-test="connection-c1"] [data-test="credentials"]').trigger('click')
    expect((w.get('input[name="token"]').element as HTMLInputElement).value).toBe('')
    await w.get('input[name="token"]').setValue('new-secret')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.updateConnection).toHaveBeenCalledWith('p1', 'c1', {
      credentials: { token: 'new-secret', teamId: 'team_abc' },
    })
  })

  it('requires an inline confirmation before deleting', async () => {
    api.deleteConnection.mockResolvedValue(undefined)
    const w = mountPanel()
    const item = () => w.get('[data-test="connection-c1"]')
    await item().get('[data-test="delete"]').trigger('click')
    expect(api.deleteConnection).not.toHaveBeenCalled()

    await item().get('[data-test="cancel-delete"]').trigger('click')
    expect(item().find('[data-test="confirm-delete"]').exists()).toBe(false)

    await item().get('[data-test="delete"]').trigger('click')
    await item().get('[data-test="confirm-delete"]').trigger('click')
    await flushPromises()
    expect(api.deleteConnection).toHaveBeenCalledWith('p1', 'c1')
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('shows the error when a delete fails', async () => {
    api.deleteConnection.mockRejectedValue(new ApiError(500, 'Échec.'))
    const w = mountPanel()
    await w.get('[data-test="connection-c1"] [data-test="delete"]').trigger('click')
    await w.get('[data-test="confirm-delete"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-test="list-error"]').text()).toBe('Échec.')
    expect(w.emitted('changed')).toBeUndefined()
  })
})
