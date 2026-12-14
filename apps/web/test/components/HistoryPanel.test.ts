// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import HistoryPanel from '~/components/dashboard/HistoryPanel.vue'
import type { ApiCheckHistory, ApiConnection, ApiIncident, ApiIntegration } from '~/utils/api-types'

const api = vi.hoisted(() => ({ checkHistory: vi.fn(), listIncidents: vi.fn() }))

vi.mock('~/composables/useApi', async () => {
  const actual =
    await vi.importActual<typeof import('~/composables/useApi')>('~/composables/useApi')
  return { ...actual, useApi: () => api }
})

const connections: ApiConnection[] = [
  {
    id: 'c1',
    projectId: 'p',
    integrationId: 'vercel',
    label: 'Prod',
    config: {},
    secretFields: [],
    createdAt: '',
    updatedAt: '',
  },
]
const integrations: ApiIntegration[] = [
  {
    id: 'vercel',
    name: 'Vercel',
    checks: [{ id: 'deploy', title: 'Dernier déploiement' }],
    credentialsSchema: [],
  },
]

const history = (over: Partial<ApiCheckHistory> = {}): ApiCheckHistory => ({
  from: '2026-12-14T00:00:00.000Z',
  to: '2026-12-14T10:00:00.000Z',
  series: [
    {
      connectionId: 'c1',
      checkId: 'deploy',
      segments: [
        {
          status: 'ok',
          from: '2026-12-14T01:00:00.000Z',
          to: '2026-12-14T04:00:00.000Z',
          message: 'Tout va bien',
        },
        {
          status: 'error',
          from: '2026-12-14T04:00:00.000Z',
          to: '2026-12-14T05:00:00.000Z',
          message: '<b>Panne</b>',
        },
        {
          status: 'unknown',
          from: '2026-12-14T05:00:00.000Z',
          to: '2026-12-14T08:00:00.000Z',
          message: '',
        },
      ],
    },
  ],
  ...over,
})

const incident = (over: Partial<ApiIncident> = {}): ApiIncident => ({
  id: 'i1',
  connectionId: 'c1',
  severity: 'error',
  summary: 'Site <i>down</i>',
  openedAt: '2026-12-14T08:00:00.000Z',
  resolvedAt: '2026-12-14T10:15:00.000Z',
  ...over,
})

function mountPanel() {
  return mount(HistoryPanel, { props: { projectId: 'p', connections, integrations } })
}

beforeEach(() => {
  api.checkHistory.mockReset().mockResolvedValue(history())
  api.listIncidents.mockReset().mockResolvedValue({ incidents: [], nextBefore: null })
})
afterEach(() => vi.useRealTimers())

describe('HistoryPanel timelines', () => {
  it('requests 24h history and renders proportional segments', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    expect(api.checkHistory).toHaveBeenCalledWith('p', '24h')
    expect(wrapper.text()).toContain('04 / Historique')
    expect(wrapper.find('h3').text()).toContain('Prod')
    expect(wrapper.find('h3').text()).toContain('Vercel')
    expect(wrapper.find('[data-test="bar-row"]').text()).toContain('Dernier déploiement')
    expect(wrapper.find('[data-test="bar"]').attributes('aria-hidden')).toBe('true')
    const segments = wrapper.findAll('[data-test="segment"]')
    expect(segments).toHaveLength(3)
    expect(segments[0]!.attributes('style')).toContain('left: 10%')
    expect(segments[0]!.attributes('style')).toContain('width: 30%')
    expect(segments[1]!.attributes('style')).toContain('left: 40%')
    expect(segments[1]!.attributes('style')).toContain('width: 10%')
    expect(segments[1]!.attributes('style')).toContain('var(--status-bad)')
    expect(segments[1]!.attributes('title')).toMatch(/^Bloqué · .+–.+ · <b>Panne<\/b>$/)
  })

  it('computes availability ignoring gaps and unknown, with an accessible summary', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    // 3 h ok over 4 h with a known result.
    expect(wrapper.find('[data-test="availability"]').text()).toBe('75,0 %')
    expect(wrapper.find('[data-test="summary"]').classes()).toContain('sr-only')
    expect(wrapper.find('[data-test="summary"]').text()).toBe(
      'Dernier déploiement : disponibilité 75,0 %, 1 période(s) en avertissement ou en erreur.',
    )
  })

  it('shows a dash when there is no data', async () => {
    api.checkHistory.mockResolvedValue(
      history({ series: [{ connectionId: 'c1', checkId: 'deploy', segments: [] }] }),
    )
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.find('[data-test="availability"]').text()).toBe('—')
    expect(wrapper.findAll('[data-test="segment"]')).toHaveLength(0)
    expect(wrapper.find('[data-test="summary"]').text()).toContain('aucune donnée')
  })

  it('refetches when the range changes', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.find('[data-test="range-24h"]').attributes('aria-pressed')).toBe('true')
    await wrapper.find('[data-test="range-7d"]').trigger('click')
    await flushPromises()
    expect(api.checkHistory).toHaveBeenLastCalledWith('p', '7d')
    expect(wrapper.find('[data-test="range-7d"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-test="range-24h"]').attributes('aria-pressed')).toBe('false')
  })

  it('never renders messages as HTML', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.find('b').exists()).toBe(false)
  })
})

describe('HistoryPanel incidents', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'))
  })

  it('lists incidents with severity, label, dates and duration', async () => {
    api.listIncidents.mockResolvedValue({
      incidents: [
        incident(),
        incident({
          id: 'i2',
          severity: 'warning',
          openedAt: '2026-12-14T11:25:00.000Z',
          resolvedAt: null,
        }),
        incident({ id: 'i3', resolvedAt: '2026-12-14T08:12:00.000Z' }),
      ],
      nextBefore: null,
    })
    const wrapper = mountPanel()
    await flushPromises()
    expect(api.listIncidents).toHaveBeenCalledWith('p', { state: 'all', limit: 20 })
    const items = wrapper.findAll('[data-test="incident"]')
    expect(items).toHaveLength(3)
    expect(items[0]!.text()).toContain('Erreur')
    expect(items[0]!.text()).toContain('Prod')
    expect(items[0]!.text()).toContain('Site <i>down</i>')
    expect(items[0]!.find('i').exists()).toBe(false)
    expect(items[0]!.find('[data-test="opened"]').text()).toMatch(
      /^ouvert le 14\/12\/2026 à \d{2}h\d{2}$/,
    )
    expect(items[0]!.find('[data-test="resolved"]').text()).toMatch(/^résolu le 14\/12\/2026/)
    expect(items[0]!.find('[data-test="duration"]').text()).toBe('2 h 15 min')
    expect(items[1]!.find('[data-test="severity"]').text()).toBe('Avertissement')
    expect(items[1]!.find('[data-test="resolved"]').text()).toBe('en cours')
    expect(items[1]!.find('[data-test="duration"]').text()).toBe('en cours depuis 35 min')
    expect(items[2]!.find('[data-test="duration"]').text()).toBe('12 min')
    expect(wrapper.find('[data-test="more"]').exists()).toBe(false)
  })

  it('loads more with nextBefore', async () => {
    api.listIncidents
      .mockResolvedValueOnce({ incidents: [incident()], nextBefore: '2026-12-14T08:00:00.000Z' })
      .mockResolvedValueOnce({ incidents: [incident({ id: 'i9' })], nextBefore: null })
    const wrapper = mountPanel()
    await flushPromises()
    await wrapper.find('[data-test="more"]').trigger('click')
    await flushPromises()
    expect(api.listIncidents).toHaveBeenLastCalledWith('p', {
      state: 'all',
      limit: 20,
      before: '2026-12-14T08:00:00.000Z',
    })
    expect(wrapper.findAll('[data-test="incident"]')).toHaveLength(2)
    expect(wrapper.find('[data-test="more"]').exists()).toBe(false)
  })

  it('shows the empty state', async () => {
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.find('[data-test="no-incidents"]').text()).toBe('Aucun incident sur la période.')
  })
})

describe('HistoryPanel failures', () => {
  it('shows a local error and retries', async () => {
    api.checkHistory.mockRejectedValueOnce(new Error('x'))
    api.listIncidents.mockRejectedValueOnce(new Error('x'))
    const wrapper = mountPanel()
    await flushPromises()
    expect(wrapper.find('[data-test="error"]').text()).toContain(
      "Impossible de charger l'historique.",
    )
    await wrapper.find('[data-test="retry"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-test="error"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-test="segment"]').length).toBeGreaterThan(0)
    expect(api.checkHistory).toHaveBeenCalledTimes(2)
  })
})
