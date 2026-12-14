// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import ConnectionForm from '~/components/dashboard/ConnectionForm.vue'
import type { ApiConnection, ApiIntegration } from '~/utils/api-types'

const integrations: ApiIntegration[] = [
  {
    id: 'vercel',
    name: 'Vercel',
    checks: [],
    credentialsSchema: [
      { key: 'token', label: 'Token', secret: true, optional: false, pattern: '[A-Za-z0-9]{8,}' },
      { key: 'teamId', label: 'Team', secret: false, optional: true, pattern: 'team_[a-z0-9]+' },
    ],
  },
  {
    id: 'stripe',
    name: 'Stripe',
    checks: [],
    credentialsSchema: [
      { key: 'apiKey', label: 'Clé', secret: true, optional: false, pattern: null },
    ],
  },
]

const connection: ApiConnection = {
  id: 'c1',
  projectId: 'p1',
  integrationId: 'vercel',
  label: 'Prod',
  config: { teamId: 'team_abc' },
  secretFields: ['token'],
  createdAt: '',
  updatedAt: '',
}

const mountForm = (props: Record<string, unknown>) =>
  mount(ConnectionForm, { props: { integrations, mode: 'create', ...props } })

describe('ConnectionForm', () => {
  it('renders secret fields as non-autofilled password inputs', () => {
    const w = mountForm({})
    const token = w.find('input[name="token"]')
    expect(token.attributes('type')).toBe('password')
    expect(token.attributes('autocomplete')).toBe('off')
    expect(token.attributes('spellcheck')).toBe('false')
    expect(w.find('input[name="teamId"]').attributes('type')).toBe('text')
    expect(w.text()).toContain('(facultatif)')
  })

  it('blocks submit on missing required fields and invalid format', async () => {
    const w = mountForm({})
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')).toBeUndefined()
    expect(w.text()).toContain('Champ requis.')

    await w.find('input[name="label"]').setValue('Prod')
    await w.find('input[name="token"]').setValue('short')
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')).toBeUndefined()
    expect(w.text()).toContain('Format invalide.')
    const token = w.find('input[name="token"]')
    expect(token.attributes('aria-invalid')).toBe('true')
    const describedBy = token.attributes('aria-describedby')!
    expect(w.find(`[id="${describedBy}"]`).text()).toBe('Format invalide.')
  })

  it('anchors the pattern on the whole value', async () => {
    const w = mountForm({})
    await w.find('input[name="label"]').setValue('Prod')
    await w.find('input[name="token"]').setValue('abcdefgh!')
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')).toBeUndefined()
  })

  it('omits empty optional fields from the body', async () => {
    const w = mountForm({})
    await w.find('input[name="label"]').setValue('Prod')
    await w.find('input[name="token"]').setValue('abcdefgh1')
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')![0]).toEqual([
      { integrationId: 'vercel', label: 'Prod', credentials: { token: 'abcdefgh1' } },
    ])
  })

  it('validates an optional field when it is filled', async () => {
    const w = mountForm({})
    await w.find('input[name="label"]').setValue('Prod')
    await w.find('input[name="token"]').setValue('abcdefgh1')
    await w.find('input[name="teamId"]').setValue('nope')
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')).toBeUndefined()
    expect(w.text()).toContain('Format invalide.')
  })

  it('switches credential fields with the selected integration', async () => {
    const w = mountForm({})
    await w.find('select').setValue('stripe')
    expect(w.find('input[name="apiKey"]').exists()).toBe(true)
    expect(w.find('input[name="token"]').exists()).toBe(false)
  })

  it('shows errors passed by the parent', () => {
    const w = mountForm({
      errors: { token: 'Token rejeté.', label: 'Nom déjà pris.' },
      formError: 'Erreur serveur.',
    })
    expect(w.text()).toContain('Token rejeté.')
    expect(w.text()).toContain('Nom déjà pris.')
    expect(w.find('[role="alert"]').text()).toBe('Erreur serveur.')
    expect(w.find('input[name="token"]').attributes('aria-invalid')).toBe('true')
  })

  it('rename mode only edits the label', async () => {
    const w = mountForm({ mode: 'rename', connection })
    expect(w.findAll('input')).toHaveLength(1)
    await w.find('input[name="label"]').setValue('Staging')
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')![0]).toEqual([{ label: 'Staging' }])
  })

  it('credentials mode never pre-fills secrets but pre-fills plain config', async () => {
    const w = mountForm({ mode: 'credentials', connection })
    expect(w.text()).toContain('un secret laissé vide reste inchangé')
    expect((w.find('input[name="token"]').element as HTMLInputElement).value).toBe('')
    expect((w.find('input[name="teamId"]').element as HTMLInputElement).value).toBe('team_abc')
    expect(w.find('input[name="label"]').exists()).toBe(false)

    await w.find('input[name="token"]').setValue('abcdefgh1')
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')![0]).toEqual([
      { credentials: { token: 'abcdefgh1', teamId: 'team_abc' } },
    ])
  })

  it('credentials mode keeps a stored secret left empty', async () => {
    const w = mountForm({ mode: 'credentials', connection })
    await w.find('form').trigger('submit')
    expect(w.text()).not.toContain('Champ requis.')
    expect(w.emitted('submit')![0]).toEqual([{ credentials: { teamId: 'team_abc' } }])

    const token = w.find('input[name="token"]')
    const hintId = token.attributes('aria-describedby')!
    expect(w.find(`[id="${hintId}"]`).text()).toBe(
      'Laisser vide pour conserver la valeur enregistrée.',
    )
  })

  it('credentials mode still requires a secret that is not stored', async () => {
    const w = mountForm({ mode: 'credentials', connection: { ...connection, secretFields: [] } })
    expect(w.text()).not.toContain('Laisser vide')
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')).toBeUndefined()
    expect(w.text()).toContain('Champ requis.')
  })

  it('create mode keeps secrets required', async () => {
    const w = mountForm({})
    expect(w.text()).not.toContain('Laisser vide')
    await w.find('input[name="label"]').setValue('Prod')
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')).toBeUndefined()
    expect(w.text()).toContain('Champ requis.')
  })

  it('emits cancel and ignores submit while pending', async () => {
    const w = mountForm({ pending: true })
    expect(w.find('button[type="submit"]').attributes('disabled')).toBeDefined()
    await w.find('form').trigger('submit')
    expect(w.emitted('submit')).toBeUndefined()

    const w2 = mountForm({})
    await w2.find('button.outline').trigger('click')
    expect(w2.emitted('cancel')).toHaveLength(1)
  })

  describe('field help', () => {
    const helpIntegrations = (help: Record<string, string | undefined>): ApiIntegration[] => [
      {
        id: 'vercel',
        name: 'Vercel',
        checks: [],
        credentialsSchema: [
          {
            key: 'token',
            label: 'Token',
            secret: true,
            optional: false,
            pattern: null,
            help: help.text,
            helpUrl: help.url,
          },
          { key: 'teamId', label: 'Team', secret: false, optional: true, pattern: null },
        ],
      },
      integrations[1]!,
    ]
    const mountHelp = (help: Record<string, string | undefined>) =>
      mount(ConnectionForm, {
        attachTo: document.body,
        props: { integrations: helpIntegrations(help), mode: 'create' },
      })
    const toggle = (w: ReturnType<typeof mountHelp>, name: string) =>
      w.find(`button[aria-label="Aide : ${name}"]`)

    it('shows the toggle only for fields with help, plus the label field', () => {
      const w = mountHelp({ text: 'Dans Settings.' })
      expect(toggle(w, 'Token').exists()).toBe(true)
      expect(toggle(w, 'Team').exists()).toBe(false)
      expect(toggle(w, 'Nom de la connexion').exists()).toBe(true)
      w.unmount()
    })

    it('toggles the panel and aria-expanded without submitting', async () => {
      const w = mountHelp({ text: 'Dans Settings.' })
      const btn = toggle(w, 'Token')
      expect(btn.attributes('type')).toBe('button')
      expect(btn.attributes('aria-expanded')).toBe('false')
      await btn.trigger('click')
      expect(btn.attributes('aria-expanded')).toBe('true')
      const panel = w.find(`[id="${btn.attributes('aria-controls')}"]`)
      expect(panel.text()).toContain('Dans Settings.')
      expect(w.find('input[name="token"]').attributes('aria-describedby')).toContain(
        panel.attributes('id')!,
      )
      expect(w.emitted('submit')).toBeUndefined()
      await btn.trigger('click')
      expect(btn.attributes('aria-expanded')).toBe('false')
      expect(w.find(`[id="${btn.attributes('aria-controls')}"]`).exists()).toBe(false)
      w.unmount()
    })

    it('shows the static help of the label field', async () => {
      const w = mountHelp({ text: 'x' })
      await toggle(w, 'Nom de la connexion').trigger('click')
      expect(w.text()).toContain("Un nom libre pour t'y retrouver, par exemple Portfolio prod.")
      w.unmount()
    })

    it('renders the link only for https urls', async () => {
      const w = mountHelp({ text: 'x', url: 'https://vercel.com/account/tokens' })
      await toggle(w, 'Token').trigger('click')
      const a = w.find('a')
      expect(a.text()).toBe('Ouvrir la page')
      expect(a.attributes('href')).toBe('https://vercel.com/account/tokens')
      expect(a.attributes('target')).toBe('_blank')
      expect(a.attributes('rel')).toBe('noopener noreferrer')
      w.unmount()

      for (const url of ['javascript:alert(1)', 'http://vercel.com']) {
        const w2 = mountHelp({ text: 'x', url })
        await toggle(w2, 'Token').trigger('click')
        expect(w2.find('a').exists()).toBe(false)
        w2.unmount()
      }
    })

    it('closes on Escape and focuses the button', async () => {
      const w = mountHelp({ text: 'x' })
      const btn = toggle(w, 'Token')
      await btn.trigger('click')
      await w
        .find(`[id="${btn.attributes('aria-controls')}"]`)
        .trigger('keydown', { key: 'Escape' })
      expect(btn.attributes('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(btn.element)
      w.unmount()
    })

    it('keeps label/input association and renders help as text', async () => {
      const w = mountHelp({ text: 'Voir <b>Settings</b>' })
      const input = w.find('input[name="token"]')
      expect(w.find(`label[for="${input.attributes('id')}"]`).exists()).toBe(true)
      expect(toggle(w, 'Token').element.closest('label')).toBeNull()
      await toggle(w, 'Token').trigger('click')
      expect(w.find('.panel b').exists()).toBe(false)
      expect(w.find('.panel').text()).toBe('Voir <b>Settings</b>')
      w.unmount()
    })

    it('closes open panels when the integration changes', async () => {
      const w = mountHelp({ text: 'x' })
      await toggle(w, 'Token').trigger('click')
      await w.find('select').setValue('stripe')
      expect(w.find('.panel').exists()).toBe(false)
      w.unmount()
    })
  })
})
