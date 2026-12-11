// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'
import { nextTick } from 'vue'
import SideNav from '~/components/landing/SideNav.vue'
import { landingLinks } from '~/utils/landing-nav'

const mountNav = () =>
  mount(SideNav, { attachTo: document.body, global: { stubs: { NuxtLink: RouterLinkStub } } })

describe('SideNav', () => {
  it('renders the section links with their targets', () => {
    const wrapper = mountNav()
    const links = wrapper.findAllComponents(RouterLinkStub)
    expect(links.map((l) => l.props('to'))).toEqual(landingLinks.map((l) => l.href))
    expect(wrapper.get('nav').attributes('aria-label')).toBe('Navigation des sections')
    wrapper.unmount()
  })

  it('is hidden and inert by default', () => {
    const wrapper = mountNav()
    const nav = wrapper.get('nav')
    expect(nav.classes()).not.toContain('shown')
    expect(nav.attributes('inert')).toBeDefined()
    wrapper.unmount()
  })
})

describe('SideNav with IntersectionObserver', () => {
  type Observer = { cb: (e: unknown[]) => void; targets: Element[] }
  let observers: Observer[]

  beforeEach(() => {
    observers = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        o: Observer
        constructor(cb: Observer['cb']) {
          this.o = { cb, targets: [] }
          observers.push(this.o)
        }
        observe(el: Element) {
          this.o.targets.push(el)
        }
        disconnect() {}
      },
    )
    for (const id of ['top', ...landingLinks.map((l) => l.href.replace('/#', ''))]) {
      const el = document.createElement('section')
      el.id = id
      document.body.appendChild(el)
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('shows once the hero leaves the viewport', async () => {
    const wrapper = mountNav()
    const hero = observers.find((o) => o.targets[0]?.id === 'top' && o.targets.length === 1)!
    hero.cb([{ isIntersecting: false, target: hero.targets[0] }])
    await nextTick()
    expect(wrapper.get('nav').classes()).toContain('shown')
    expect(wrapper.get('nav').attributes('inert')).toBeUndefined()
    wrapper.unmount()
  })

  it('marks the last section above 35% of the viewport as current', async () => {
    vi.stubGlobal('innerHeight', 1000)
    const tops: Record<string, number> = {
      probleme: -500,
      solution: 200,
      integrations: 900,
      principes: 1500,
      'feuille-de-route': 2000,
    }
    for (const [id, top] of Object.entries(tops)) {
      vi.spyOn(document.getElementById(id)!, 'getBoundingClientRect').mockReturnValue({
        top,
      } as DOMRect)
    }
    const wrapper = mountNav()
    await nextTick()
    const current = wrapper
      .findAllComponents(RouterLinkStub)
      .filter((l) => l.attributes('aria-current') === 'location')
    expect(current.map((l) => l.props('to'))).toEqual(['/#solution'])
    wrapper.unmount()
  })
})
