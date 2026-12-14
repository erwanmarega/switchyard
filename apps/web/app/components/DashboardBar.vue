<script setup lang="ts">
import { navigateTo, ref } from '#imports'
import { useAuth } from '~/composables/useAuth'

defineProps<{ project?: string }>()

const { user, logout } = useAuth()
const pending = ref(false)

async function onLogout() {
  pending.value = true
  try {
    await logout()
  } finally {
    pending.value = false
    await navigateTo('/')
  }
}
</script>

<template>
  <header class="bar">
    <div class="trail">
      <NuxtLink to="/" class="brand" aria-label="Switchyard, accueil">
        <svg
          width="28"
          height="16"
          viewBox="0 0 28 16"
          aria-hidden="true"
          shape-rendering="crispEdges"
        >
          <rect x="0" y="4" width="28" height="2" fill="currentColor" />
          <rect x="0" y="10" width="28" height="2" fill="currentColor" />
          <rect x="4" y="2" width="2" height="12" fill="currentColor" />
          <rect x="12" y="2" width="2" height="12" fill="currentColor" />
          <rect x="20" y="2" width="2" height="12" fill="currentColor" />
          <rect x="22" y="5" width="6" height="6" fill="var(--signal)" />
        </svg>
        <span class="name">Switchyard</span>
      </NuxtLink>
      <span class="sep" aria-hidden="true">/</span>
      <NuxtLink to="/dashboard" class="crumb" :aria-current="project ? undefined : 'page'"
        >Projets</NuxtLink
      >
      <template v-if="project">
        <span class="sep" aria-hidden="true">/</span>
        <span class="crumb current" aria-current="page">{{ project }}</span>
      </template>
    </div>
    <div class="account">
      <template v-if="user">
        <span class="lamp" aria-hidden="true"></span>
        <span class="email">{{ user.email }}</span>
      </template>
      <button class="logout" type="button" :disabled="pending" @click="onLogout">
        <PixelIcon name="logout" />{{ pending ? 'Déconnexion…' : 'Se déconnecter' }}
      </button>
    </div>
  </header>
</template>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 64px;
  padding: 0 32px;
  background: var(--paper);
  color: var(--dash-ink);
  border-bottom: 1px solid var(--dash-line);
}
.trail {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.brand {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  text-decoration: none;
  color: var(--prussian);
}
.name {
  font-family: var(--font-pixel);
  font-size: 22px;
  line-height: 1;
  color: var(--prussian);
}
.sep {
  flex: none;
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--dash-faint);
}
.crumb {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--dash-muted);
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
a.crumb:hover {
  color: var(--prussian);
  text-decoration: underline;
}
.crumb[aria-current='page'] {
  display: block;
  line-height: 44px;
  color: var(--prussian);
}
.account {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.lamp {
  flex: none;
  width: 8px;
  height: 8px;
  background: var(--prussian);
}
.email {
  margin-right: 6px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--dash-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.logout {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 14px;
  border: 1px solid var(--prussian);
  border-radius: 0;
  background: transparent;
  color: var(--prussian);
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.logout:hover {
  background: var(--dash-panel);
}
.logout:focus-visible {
  outline-color: var(--prussian);
}
.logout:disabled {
  opacity: 0.6;
  cursor: progress;
}
@media (max-width: 820px) {
  .bar {
    padding: 8px 20px;
  }
  .email,
  .lamp {
    display: none;
  }
  .name {
    font-size: 20px;
  }
}
</style>
