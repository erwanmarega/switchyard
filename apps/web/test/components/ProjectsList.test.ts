// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import type { ApiProject } from '~/utils/api-types'

const api = {
  createProject: vi.fn(),
  renameProject: vi.fn(),
  deleteProject: vi.fn(),
}
vi.mock('~/composables/useApi', async () => ({
  ...(await vi.importActual<typeof import('~/composables/useApi')>('~/composables/useApi')),
  useApi: () => api,
}))

import { ApiError } from '~/composables/useApi'
import ProjectsList from '~/components/dashboard/ProjectsList.vue'
import ProjectCreateForm from '~/components/dashboard/ProjectCreateForm.vue'
import EmptyState from '~/components/dashboard/EmptyState.vue'

const project = (id: string, name: string): ApiProject => ({
  id,
  name,
  createdAt: '2026-01-02T10:00:00.000Z',
  updatedAt: '2026-01-02T10:00:00.000Z',
})

const mountList = (projects: ApiProject[]) =>
  mount(ProjectsList, {
    props: { projects },
    global: {
      stubs: { NuxtLink: RouterLinkStub, PixelIcon: true },
      components: {
        DashboardEmptyState: EmptyState,
        DashboardProjectCreateForm: ProjectCreateForm,
      },
    },
  })

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset())
})

describe('ProjectsList', () => {
  it('lists projects as links to their page', () => {
    const wrapper = mountList([project('p1', 'alpha'), project('p2', 'beta')])
    const links = wrapper.findAllComponents(RouterLinkStub)
    expect(links.map((l) => l.props('to'))).toEqual(['/dashboard/p1', '/dashboard/p2'])
    expect(links[0]!.text()).toContain('alpha')
  })

  it('shows the empty state with a create form when there is no project', () => {
    const wrapper = mountList([])
    expect(wrapper.text()).toContain('Crée ton premier projet')
    expect(wrapper.find('input#project-name').exists()).toBe(true)
  })

  it('creates a project and appends it', async () => {
    api.createProject.mockResolvedValue(project('p3', 'gamma'))
    const wrapper = mountList([project('p1', 'alpha')])
    await wrapper.get('input#project-name').setValue('  gamma ')
    await wrapper.get('form.create').trigger('submit')
    await flushPromises()
    expect(api.createProject).toHaveBeenCalledWith('gamma')
    expect(wrapper.findAllComponents(RouterLinkStub)).toHaveLength(2)
    expect(wrapper.emitted('changed')![0]![0]).toHaveLength(2)
  })

  it('validates the name before calling the API', async () => {
    const wrapper = mountList([project('p1', 'alpha')])
    await wrapper.get('form.create').trigger('submit')
    expect(wrapper.get('[role="alert"]').text()).toBe('Donne un nom à ton projet.')
    await wrapper.get('input#project-name').setValue('x'.repeat(101))
    await wrapper.get('form.create').trigger('submit')
    expect(wrapper.get('[role="alert"]').text()).toContain('100')
    expect(api.createProject).not.toHaveBeenCalled()
  })

  it('shows a conflict message on 409', async () => {
    api.createProject.mockRejectedValue(new ApiError(409, 'conflict'))
    const wrapper = mountList([project('p1', 'alpha')])
    await wrapper.get('input#project-name').setValue('alpha')
    await wrapper.get('form.create').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Un projet porte déjà ce nom.')
  })

  it('shows the server message on other failures', async () => {
    api.createProject.mockRejectedValue(new ApiError(0, 'Le serveur est injoignable.'))
    const wrapper = mountList([project('p1', 'alpha')])
    await wrapper.get('input#project-name').setValue('beta')
    await wrapper.get('form.create').trigger('submit')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toBe('Le serveur est injoignable.')
  })

  it('renames a project inline', async () => {
    api.renameProject.mockResolvedValue(project('p1', 'renamed'))
    const wrapper = mountList([project('p1', 'alpha')])
    await wrapper.get('button[aria-label="Renommer alpha"]').trigger('click')
    const input = wrapper.get('form.edit input')
    expect((input.element as HTMLInputElement).value).toBe('alpha')
    await input.setValue('renamed')
    await wrapper.get('form.edit').trigger('submit')
    await flushPromises()
    expect(api.renameProject).toHaveBeenCalledWith('p1', 'renamed')
    expect(wrapper.find('form.edit').exists()).toBe(false)
    expect(wrapper.findComponent(RouterLinkStub).text()).toContain('renamed')
  })

  it('keeps the rename form open and reports a conflict', async () => {
    api.renameProject.mockRejectedValue(new ApiError(409, 'conflict'))
    const wrapper = mountList([project('p1', 'alpha'), project('p2', 'beta')])
    await wrapper.get('button[aria-label="Renommer alpha"]').trigger('click')
    await wrapper.get('form.edit input').setValue('beta')
    await wrapper.get('form.edit').trigger('submit')
    await flushPromises()
    expect(wrapper.get('form.edit [role="alert"]').text()).toBe('Un projet porte déjà ce nom.')
  })

  it('asks for confirmation naming the project before deleting', async () => {
    api.deleteProject.mockResolvedValue(undefined)
    const wrapper = mountList([project('p1', 'alpha'), project('p2', 'beta')])
    await wrapper.get('button[aria-label="Supprimer alpha"]').trigger('click')
    expect(api.deleteProject).not.toHaveBeenCalled()
    const confirm = wrapper.get('.confirm')
    expect(confirm.text()).toContain('alpha')
    expect(confirm.text()).toContain('connexions')
    await confirm.get('button.danger').trigger('click')
    await flushPromises()
    expect(api.deleteProject).toHaveBeenCalledWith('p1')
    expect(wrapper.findAllComponents(RouterLinkStub)).toHaveLength(1)
  })

  it('cancels a deletion without calling the API', async () => {
    const wrapper = mountList([project('p1', 'alpha')])
    await wrapper.get('button[aria-label="Supprimer alpha"]').trigger('click')
    await wrapper.get('.confirm button:not(.danger)').trigger('click')
    expect(wrapper.find('.confirm').exists()).toBe(false)
    expect(api.deleteProject).not.toHaveBeenCalled()
  })

  it('reports a failed deletion and keeps the project', async () => {
    api.deleteProject.mockRejectedValue(new ApiError(500, 'Une erreur est survenue.'))
    const wrapper = mountList([project('p1', 'alpha')])
    await wrapper.get('button[aria-label="Supprimer alpha"]').trigger('click')
    await wrapper.get('.confirm button.danger').trigger('click')
    await flushPromises()
    expect(wrapper.get('.confirm [role="alert"]').text()).toBe('Une erreur est survenue.')
  })
})
