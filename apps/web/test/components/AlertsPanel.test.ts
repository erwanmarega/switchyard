// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AlertsPanel from '~/components/dashboard/AlertsPanel.vue'
import type { ApiAlertChannel, ApiAlertChannelList } from '~/utils/api-types'

const api = vi.hoisted(() => ({
  createAlertChannel: vi.fn(),
  updateAlertChannel: vi.fn(),
  deleteAlertChannel: vi.fn(),
  testAlertChannel: vi.fn(),
}))

vi.mock('~/composables/useApi', async () => {
  const actual =
    await vi.importActual<typeof import('~/composables/useApi')>('~/composables/useApi')
  return { ...actual, useApi: () => api }
})

const { ApiError } = await import('~/composables/useApi')

const channel = (over: Partial<ApiAlertChannel> = {}): ApiAlertChannel => ({
  id: 'a1',
  projectId: 'p1',
  kind: 'discord',
  label: 'Equipe',
  enabled: true,
  destination: 'Webhook Discord',
  lastDeliveryAt: null,
  lastDeliveryOk: null,
  createdAt: '',
  updatedAt: '',
  ...over,
})

const list = (over: Partial<ApiAlertChannelList> = {}): ApiAlertChannelList => ({
  channels: [
    channel(),
    channel({
      id: 'a2',
      kind: 'email',
      label: 'Moi',
      destination: 'me@example.com',
      enabled: false,
      lastDeliveryAt: '2026-01-01T10:00:00Z',
      lastDeliveryOk: true,
    }),
    channel({
      id: 'a3',
      label: 'Cassé',
      lastDeliveryAt: '2026-01-01T10:00:00Z',
      lastDeliveryOk: false,
    }),
  ],
  emailAvailable: true,
  accountEmail: 'me@example.com',
  emailVerified: true,
  ...over,
})

const mountPanel = (data: ApiAlertChannelList | null = list(), error = '') =>
  mount(AlertsPanel, {
    global: { stubs: { PixelIcon: true } },
    props: { projectId: 'p1', data, error },
  })

const WEBHOOK = 'https://discord.com/api/webhooks/123/secret-token'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('AlertsPanel', () => {
  it('renders channels with kind, destination and last delivery', () => {
    const w = mountPanel()
    const a1 = w.get('[data-test="channel-a1"]')
    expect(a1.get('h3').text()).toBe('Equipe')
    expect(a1.get('[data-test="kind"]').text()).toBe('DISCORD')
    expect(a1.get('[data-test="destination"]').text()).toBe('Webhook Discord')
    expect(a1.get('[data-test="delivery"]').text()).toBe('Aucun envoi pour l’instant')
    const a2 = w.get('[data-test="channel-a2"]')
    expect(a2.get('[data-test="kind"]').text()).toBe('EMAIL')
    expect(a2.get('[data-test="destination"]').text()).toBe('me@example.com')
    expect(a2.get('[data-test="delivery"]').text()).toContain('Dernier envoi : réussi')
    expect(w.get('[data-test="channel-a3"] [data-test="delivery"]').text()).toContain(
      'Dernier envoi : échec',
    )
    expect(a1.get('[data-test="toggle"]').attributes('aria-pressed')).toBe('true')
    expect(a2.get('[data-test="toggle"]').attributes('aria-pressed')).toBe('false')
  })

  it('shows the load error and disables adding when there is no data', () => {
    const w = mountPanel(null, 'Impossible de charger les alertes.')
    expect(w.get('[data-test="load-error"]').text()).toContain('Impossible')
    expect(w.get('[data-test="add"]').attributes('disabled')).toBeDefined()
  })

  it('creates a discord channel and clears the webhook URL', async () => {
    api.createAlertChannel.mockResolvedValue(channel())
    const w = mountPanel()
    await w.get('[data-test="add"]').trigger('click')
    await w.get('input[name="label"]').setValue(' Equipe ')
    await w.get('input[name="webhookUrl"]').setValue(WEBHOOK)
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.createAlertChannel).toHaveBeenCalledWith('p1', {
      kind: 'discord',
      label: 'Equipe',
      webhookUrl: WEBHOOK,
    })
    expect(w.emitted('changed')).toHaveLength(1)
    expect(w.find('form').exists()).toBe(false)
    expect(w.html()).not.toContain('secret-token')
    // Reopening the form shows an empty field.
    await w.get('[data-test="add"]').trigger('click')
    expect((w.get('input[name="webhookUrl"]').element as HTMLInputElement).value).toBe('')
  })

  it('creates an email channel without a webhook URL', async () => {
    api.createAlertChannel.mockResolvedValue(channel({ kind: 'email' }))
    const w = mountPanel()
    await w.get('[data-test="add"]').trigger('click')
    await w.get('select').setValue('email')
    expect(w.get('[data-test="email-note"]').text()).toBe(
      'Les alertes seront envoyées à me@example.com.',
    )
    expect(w.find('input[name="webhookUrl"]').exists()).toBe(false)
    await w.get('input[name="label"]').setValue('Moi')
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(api.createAlertChannel).toHaveBeenCalledWith('p1', { kind: 'email', label: 'Moi' })
  })

  it('disables the email option when email is not available', async () => {
    const w = mountPanel(list({ emailAvailable: false }))
    await w.get('[data-test="add"]').trigger('click')
    expect(w.get('option[value="email"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-test="email-unavailable"]').text()).toBe(
      "L'envoi d'emails n'est pas configuré sur ce serveur.",
    )
  })

  it('disables the email option and explains why when the address is unconfirmed', async () => {
    const w = mountPanel(list({ emailVerified: false, accountEmail: '' }))
    await w.get('[data-test="add"]').trigger('click')
    expect(w.get('option[value="email"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-test="email-unverified"]').text()).toBe(
      'Confirme ton adresse email pour recevoir des alertes par email.',
    )
    expect(w.find('[data-test="email-unavailable"]').exists()).toBe(false)
  })

  it('masks the Discord webhook URL input', async () => {
    const w = mountPanel(list())
    await w.get('[data-test="add"]').trigger('click')
    const input = w.get('input[name="webhookUrl"]')
    expect(input.attributes('type')).toBe('password')
    expect(input.attributes('autocomplete')).toBe('off')
    expect(input.attributes('spellcheck')).toBe('false')
  })

  it('validates locally before calling the API', async () => {
    const w = mountPanel()
    await w.get('[data-test="add"]').trigger('click')
    await w.get('form').trigger('submit')
    expect(w.text()).toContain('Champ requis.')
    await w.get('input[name="label"]').setValue('X')
    await w.get('input[name="webhookUrl"]').setValue('https://example.com/hook')
    await w.get('form').trigger('submit')
    expect(w.text()).toContain("Cette URL n'est pas un webhook Discord.")
    expect(api.createAlertChannel).not.toHaveBeenCalled()
  })

  it('displays server issues on the field', async () => {
    api.createAlertChannel.mockRejectedValue(
      new ApiError(400, 'Requête invalide.', [{ path: 'webhookUrl', message: 'URL refusée.' }]),
    )
    const w = mountPanel()
    await w.get('[data-test="add"]').trigger('click')
    await w.get('input[name="label"]').setValue('X')
    await w.get('input[name="webhookUrl"]').setValue(WEBHOOK)
    await w.get('form').trigger('submit')
    await flushPromises()
    const input = w.get('input[name="webhookUrl"]')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(w.text()).toContain('URL refusée.')
    expect(w.emitted('changed')).toBeUndefined()
  })

  it('displays a form error from the API', async () => {
    api.createAlertChannel.mockRejectedValue(new ApiError(409, 'Limite atteinte.'))
    const w = mountPanel()
    await w.get('[data-test="add"]').trigger('click')
    await w.get('input[name="label"]').setValue('X')
    await w.get('input[name="webhookUrl"]').setValue(WEBHOOK)
    await w.get('form').trigger('submit')
    await flushPromises()
    expect(w.get('[data-test="form-error"]').text()).toBe('Limite atteinte.')
  })

  it('toggles enabled with a PATCH', async () => {
    api.updateAlertChannel.mockResolvedValue(channel())
    const w = mountPanel()
    await w.get('[data-test="channel-a1"] [data-test="toggle"]').trigger('click')
    await flushPromises()
    expect(api.updateAlertChannel).toHaveBeenCalledWith('p1', 'a1', { enabled: false })
    await w.get('[data-test="channel-a2"] [data-test="toggle"]').trigger('click')
    await flushPromises()
    expect(api.updateAlertChannel).toHaveBeenLastCalledWith('p1', 'a2', { enabled: true })
    expect(w.emitted('changed')).toHaveLength(2)
  })

  it('shows the test result and the API error', async () => {
    api.testAlertChannel.mockResolvedValueOnce({ ok: true })
    const w = mountPanel()
    await w.get('[data-test="channel-a1"] [data-test="test"]').trigger('click')
    await flushPromises()
    const ok = w.get('[data-test="channel-a1"] [data-test="test-result"]')
    expect(ok.text()).toBe('Message de test envoyé.')
    expect(ok.attributes('role')).toBe('status')

    api.testAlertChannel.mockRejectedValueOnce(new ApiError(502, 'Discord a refusé le message.'))
    await w.get('[data-test="channel-a3"] [data-test="test"]').trigger('click')
    await flushPromises()
    const bad = w.get('[data-test="channel-a3"] [data-test="test-result"]')
    expect(bad.text()).toBe('Discord a refusé le message.')
    expect(bad.attributes('role')).toBe('alert')
  })

  it('deletes only after confirmation', async () => {
    api.deleteAlertChannel.mockResolvedValue(undefined)
    const w = mountPanel()
    const item = () => w.get('[data-test="channel-a1"]')
    await item().get('[data-test="delete"]').trigger('click')
    expect(api.deleteAlertChannel).not.toHaveBeenCalled()
    await item().get('[data-test="cancel-delete"]').trigger('click')
    expect(item().find('[data-test="confirm-delete"]').exists()).toBe(false)
    await item().get('[data-test="delete"]').trigger('click')
    await item().get('[data-test="confirm-delete"]').trigger('click')
    await flushPromises()
    expect(api.deleteAlertChannel).toHaveBeenCalledWith('p1', 'a1')
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('shows a list error when deletion fails', async () => {
    api.deleteAlertChannel.mockRejectedValue(new ApiError(404, 'Alerte introuvable.'))
    const w = mountPanel()
    await w.get('[data-test="channel-a1"] [data-test="delete"]').trigger('click')
    await w.get('[data-test="confirm-delete"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-test="list-error"]').text()).toBe('Alerte introuvable.')
  })
})
