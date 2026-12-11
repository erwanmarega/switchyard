<script setup>
import { onBeforeUnmount, onMounted, ref, computed } from 'vue'
import { landingLinks } from '~/utils/landing-nav'

const links = landingLinks
const ids = links.map((l) => l.href.replace('/#', ''))
// Dark full-bleed elements: the gutter is blue next to them.
const DARK_SELECTOR = '#top, .band, #contribuer, .foot'

const visible = ref(false)
const activeId = ref(null)
// Per link: true when it sits over a dark full-bleed section (the nav can straddle an edge).
const dark = ref(ids.map(() => false))
const items = ref([])
const inert = computed(() => (visible.value ? undefined : ''))

let heroObserver = null
let darkEls = []
let frame = 0

function update() {
  frame = 0
  const threshold = window.innerHeight * 0.35
  let current = null
  for (const id of ids) {
    const el = document.getElementById(id)
    if (el && el.getBoundingClientRect().top <= threshold) current = id
  }
  activeId.value = current

  const rects = darkEls.map((el) => el.getBoundingClientRect())
  dark.value = items.value.map((li) => {
    const r = li.getBoundingClientRect()
    const y = r.top + r.height / 2
    return rects.some((d) => y >= d.top && y <= d.bottom)
  })
}

function onScroll() {
  if (!frame) frame = requestAnimationFrame(update)
}

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return

  const hero = document.getElementById('top')
  if (hero) {
    heroObserver = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1]
      visible.value = !last.isIntersecting
    })
    heroObserver.observe(hero)
  }
  darkEls = [...document.querySelectorAll(DARK_SELECTOR)]

  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onScroll, { passive: true })
  update()
})

onBeforeUnmount(() => {
  heroObserver?.disconnect()
  darkEls = []
  window.removeEventListener('scroll', onScroll)
  window.removeEventListener('resize', onScroll)
  if (frame) cancelAnimationFrame(frame)
})
</script>

<template>
  <nav class="side" :class="{ shown: visible }" aria-label="Navigation des sections" :inert="inert">
    <ul>
      <li v-for="(l, i) in links" :key="l.href" ref="items" :class="{ 'on-dark': dark[i] }">
        <NuxtLink
          :to="l.href"
          :class="{ active: activeId === l.href.replace('/#', '') }"
          :aria-current="activeId === l.href.replace('/#', '') ? 'location' : undefined"
          ><span class="station" aria-hidden="true"></span>{{ l.label }}</NuxtLink
        >
      </li>
    </ul>
  </nav>
</template>

<style scoped>
.side {
  display: none;
}
@media (min-width: 1440px) {
  .side {
    display: block;
    position: fixed;
    z-index: 900;
    top: 50%;
    left: 0;
    width: calc((100vw - var(--frame)) / 2);
    box-sizing: border-box;
    padding: 0 10px 0 18px;
    transform: translate(-8px, -50%);
    opacity: 0;
    visibility: hidden;
    transition:
      opacity 250ms,
      transform 250ms,
      visibility 0s linear 250ms;
  }
  .side.shown {
    transform: translate(0, -50%);
    opacity: 1;
    visibility: visible;
    transition-delay: 0s;
  }
  li {
    position: relative;
    --side-ink: var(--navy-ink);
    --side-line: var(--prussian);
    --side-fill: var(--paper);
  }
  li.on-dark {
    --side-ink: var(--paper);
    --side-line: var(--paper);
    --side-fill: var(--navy-ink);
  }
  ul {
    position: relative;
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 18px;
    max-width: 220px;
  }
  /* Rail drawn per item so each segment can switch theme on its own. */
  li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: -18px;
    width: 1px;
    background: var(--side-line);
  }
  li:last-child::before {
    bottom: 0;
  }
  a {
    position: relative;
    display: block;
    padding-left: 18px;
    font-family: var(--font-sans);
    font-size: 13px;
    line-height: 1.3;
    text-decoration: none;
    color: var(--side-ink);
    opacity: 0.7;
  }
  a:hover {
    opacity: 1;
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  a.active {
    opacity: 1;
    font-weight: 600;
    color: var(--side-line);
  }
  .station {
    position: absolute;
    left: -5px;
    top: 2px;
    width: 9px;
    height: 9px;
    box-sizing: border-box;
    background: var(--side-fill);
    border: 1px solid var(--side-line);
  }
  a.active .station {
    background: var(--signal);
  }
}
</style>
