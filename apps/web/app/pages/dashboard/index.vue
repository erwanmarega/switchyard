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
      <p v-if="status === 'pending' && !data" class="note" role="status">Chargement…</p>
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
.failed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--status-bad);
  color: var(--status-bad-text);
}
.failed p {
  margin: 0;
}
.failed button {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--prussian);
  border-radius: 0;
  background: transparent;
  color: var(--prussian);
  font-family: var(--font-mono);
  cursor: pointer;
}
</style>
