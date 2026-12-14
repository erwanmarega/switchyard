<script setup lang="ts">
import { definePageMeta, useAsyncData, useHead } from '#imports'
import { useApi } from '~/composables/useApi'
import type { ApiProject } from '~/utils/api-types'

useHead({ title: 'Projets — Switchyard' })
definePageMeta({ middleware: 'auth' })

const api = useApi()
const { data, error, status, refresh } = await useAsyncData('projects', () => api.listProjects())

// Keep the cached list in sync so coming back to this page does not show stale projects.
function onChanged(projects: ApiProject[]) {
  data.value = projects
}
</script>

<template>
  <div class="page">
    <DashboardBar />
    <main>
      <p v-if="status === 'pending' && !data" class="note" role="status">
        <span class="lamp" aria-hidden="true"></span>Chargement…
      </p>
      <div v-else-if="error || !data" class="failed" role="alert">
        <p>{{ error?.message || 'Impossible de charger tes projets.' }}</p>
        <button type="button" @click="refresh()">Réessayer</button>
      </div>
      <DashboardProjectsList v-else :projects="data" @changed="onChanged" />
    </main>
  </div>
</template>

<style scoped>
.page {
  min-height: 100vh;
  background: var(--paper);
  color: var(--dash-ink);
}
.note,
.failed {
  margin: 32px;
}
.note {
  display: flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--dash-muted);
}
.lamp {
  width: 8px;
  height: 8px;
  background: var(--signal);
}
@media (prefers-reduced-motion: no-preference) {
  .lamp {
    animation: blink 1.1s steps(2, jump-none) infinite;
  }
}
@keyframes blink {
  0% {
    opacity: 1;
  }
  100% {
    opacity: 0.15;
  }
}
.failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 16px 20px;
  border-left: 2px solid var(--status-bad);
  background: var(--dash-panel);
  color: var(--status-bad-text);
}
.failed p {
  margin: 0;
}
.failed button {
  min-height: 40px;
  padding: 0 14px;
  border: 1px solid var(--prussian);
  border-radius: 0;
  background: transparent;
  color: var(--prussian);
  font-family: var(--font-mono);
  font-size: 13px;
  cursor: pointer;
}
.failed button:hover {
  background: var(--paper);
}
@media (max-width: 820px) {
  .note,
  .failed {
    margin: 20px;
  }
}
</style>
