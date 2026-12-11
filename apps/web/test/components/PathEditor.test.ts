// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import PathEditor from '~/components/dashboard/PathEditor.vue'
import type { ApiConnection, ApiIntegration, ApiPath } from '~/utils/api-types'

const api = vi.hoisted(() => ({ savePath: vi.fn() }))

vi.mock('~/composables/useApi', async () => {
  const actual =
    await vi.importActual<typeof import('~/composables/useApi')>('~/composables/useApi')
  return { ...actual, useApi: () => api }
})

const { ApiError } = await import('~/composables/useApi')

const integrations: ApiIntegration[] = [
  { id: 'vercel', name: 'Vercel', checks: [], credentialsSchema: [] },
]
const connections: ApiConnection[] = [
  {
    id: 'c1',
    projectId: 'p1',
    integrationId: 'vercel',
    label: 'Prod',
    config: {},
    secretFields: [],
    createdAt: '',
    updatedAt: '',
  },
]
const path: ApiPath = {
  nodes: [
    { id: 'a', integrationId: 'domaine', label: 'Domaine', connectionId: null },
    { id: 'b', integrationId: 'vercel', label: 'Hébergement', connectionId: 'c1' },
  ],
  edges: [{ id: 'e1', from: 'a', to: 'b', label: undefined }],
}

const mountEditor = (p: ApiPath = path) =>
  mount(PathEditor, { props: { projectId: 'p1', path: p, connections, integrations } })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PathEditor', () => {
  it('saves the draft without undefined edge labels and emits the returned path', async () => {
    const returned: ApiPath = { nodes: [], edges: [] }
    api.savePath.mockResolvedValue(returned)
    const w = mountEditor()
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.savePath).toHaveBeenCalledWith('p1', {
      nodes: path.nodes,
      edges: [{ id: 'e1', from: 'a', to: 'b' }],
    })
    expect(Object.keys(api.savePath.mock.calls[0]![1].edges[0])).not.toContain('label')
    expect(w.emitted('saved')![0]).toEqual([returned])
  })

  it('does not mutate the prop and cancel emits cancel', async () => {
    const w = mountEditor()
    await w.get('[data-test="node-label"]').setValue('Changed')
    expect(path.nodes[0]!.label).toBe('Domaine')
    await w.get('[data-test="cancel"]').trigger('click')
    expect(w.emitted('cancel')).toHaveLength(1)
  })

  it('only shows the type input when there is no connection', () => {
    const w = mountEditor()
    const rows = w.findAll('[data-test="node-row"]')
    expect(rows[0]!.find('[data-test="node-type"]').exists()).toBe(true)
    expect(rows[1]!.find('[data-test="node-type"]').exists()).toBe(false)
    const options = w.findAll('datalist option').map((o) => o.attributes('value'))
    expect(options).toEqual(expect.arrayContaining(['vercel', 'domaine', 'stripe', 'resend']))
  })

  it('choosing a connection sets the integration id', async () => {
    const w = mountEditor()
    await w.findAll('[data-test="node-connection"]')[0]!.setValue('c1')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.savePath.mock.calls[0]![1].nodes[0]).toMatchObject({
      integrationId: 'vercel',
      connectionId: 'c1',
    })
  })

  it('adds a station and a track', async () => {
    const w = mountEditor()
    await w.get('[data-test="add-node"]').trigger('click')
    expect(w.findAll('[data-test="node-row"]')).toHaveLength(3)
    await w.get('[data-test="add-edge"]').trigger('click')
    expect(w.findAll('[data-test="edge-row"]')).toHaveLength(2)
  })

  it('removing a station removes its tracks', async () => {
    const w = mountEditor()
    await w.findAll('[data-test="remove-node"]')[0]!.trigger('click')
    expect(w.findAll('[data-test="node-row"]')).toHaveLength(1)
    expect(w.findAll('[data-test="edge-row"]')).toHaveLength(0)
  })

  it('removes a track', async () => {
    const w = mountEditor()
    await w.get('[data-test="remove-edge"]').trigger('click')
    expect(w.findAll('[data-test="edge-row"]')).toHaveLength(0)
  })

  it('blocks save on empty label and bad slug', async () => {
    const w = mountEditor()
    await w.get('[data-test="add-node"]').trigger('click')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.savePath).not.toHaveBeenCalled()
    const alert = w.get('[role="alert"]')
    expect(alert.text()).toContain('Gare 3 : le nom est requis.')
    expect(alert.text()).toContain('Gare 3 : le type')
    expect(w.findAll('[data-test="node-row"]')[2]!.classes()).toContain('bad')
  })

  it('rejects an invalid slug', async () => {
    const w = mountEditor()
    await w.get('[data-test="node-type"]').setValue('Bad Type')
    await w.get('form').trigger('submit')
    expect(api.savePath).not.toHaveBeenCalled()
    expect(w.get('[role="alert"]').text()).toContain('Gare 1 : le type')
  })

  it('rejects self-loops and duplicate tracks', async () => {
    const w = mountEditor()
    await w.get('[data-test="add-edge"]').trigger('click')
    await w.get('form').trigger('submit')
    expect(w.get('[role="alert"]').text()).toContain('Voie 2 : cette voie existe déjà.')

    await w.findAll('[data-test="edge-to"]')[1]!.setValue('a')
    await w.get('form').trigger('submit')
    expect(w.get('[role="alert"]').text()).toContain('ne peut pas boucler')
    expect(api.savePath).not.toHaveBeenCalled()
  })

  it('disables add buttons at the limits', () => {
    const nodes = Array.from({ length: 200 }, (_, i) => ({
      id: `n${i}`,
      integrationId: 'domaine',
      label: `G${i}`,
      connectionId: null,
    }))
    const edges = Array.from({ length: 500 }, (_, i) => ({
      id: `e${i}`,
      from: 'n0',
      to: 'n1',
    }))
    const w = mountEditor({ nodes, edges })
    expect(w.get('[data-test="add-node"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-test="add-edge"]').attributes('disabled')).toBeDefined()
  })

  it('shows the API message and issues on failure and highlights the row', async () => {
    api.savePath.mockRejectedValue(
      new ApiError(400, 'Chemin invalide.', [{ path: 'nodes.1.label', message: 'Nom trop long.' }]),
    )
    const w = mountEditor()
    await w.get('form').trigger('submit')
    await flushPromises()
    const alert = w.get('[role="alert"]')
    expect(alert.text()).toContain('Chemin invalide.')
    expect(alert.text()).toContain('Nom trop long.')
    expect(w.findAll('[data-test="node-row"]')[1]!.classes()).toContain('bad')
    expect(w.emitted('saved')).toBeUndefined()
  })
})
