// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import BandSection from '~/components/landing/BandSection.vue'

describe('BandSection', () => {
  it('keeps the exact quote text once split into word spans', () => {
    const quote = mount(BandSection).find('blockquote')
    expect(quote.text()).toBe('Quand un maillon casse, Switchyard vous montre où et pourquoi.')
    expect(quote.findAll('.w')).toHaveLength(10)
  })
})
