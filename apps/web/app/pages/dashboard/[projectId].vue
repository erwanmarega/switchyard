<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { definePageMeta, useAsyncData, useHead, useRoute } from '#imports'
import { validatePath } from '@switchyard/plugin-sdk'
import { useApi } from '~/composables/useApi'
import type { ApiPath } from '~/utils/api-types'
import { buildNodeView, toOverview, toProjectPath } from '~/utils/check-status'
import { checksRefreshDelay } from '~/utils/checks-refresh'

definePageMeta({ middleware: 'auth' })

const ID_PATTERN = /^[0-9a-zA-Z][0-9a-zA-Z-]{7,63}$/

const route = useRoute()
const rawId = route.params.projectId
const projectId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '')
const validId = ID_PATTERN.test(projectId)

const api = useApi()
// Each source loads independently and in parallel; an invalid id never hits the API.
const guarded = <T,>(load: () => Promise<T>) => (validId ? load() : Promise.resolve(null))
const [project, path, connections, checks, integrations] = await Promise.all([
  useAsyncData(`project-${projectId}`, () => guarded(() => api.getProject(projectId))),
  useAsyncData(`project-${projectId}-path`, () => guarded(() => api.getPath(projectId))),
  useAsyncData(`project-${projectId}-connections`, () =>
    guarded(() => api.listConnections(projectId)),
  ),
  useAsyncData(`project-${projectId}-checks`, () => guarded(() => api.listChecks(projectId))),
  useAsyncData('integrations', () => api.listIntegrations()),
])

const critical = [project, path, connections, checks]

function isNotFound(err: unknown): boolean {
  const e = err as { status?: number; statusCode?: number; cause?: unknown } | null | undefined
  if (!e) return false
  if ((e.status ?? e.statusCode) === 404) return true
  return e.cause ? isNotFound(e.cause) : false
}

const notFound = computed(() => !validId || critical.some((d) => isNotFound(d.error.value)))
const loadError = computed(() => critical.find((d) => d.error.value)?.error.value ?? null)
const ready = computed(() => critical.every((d) => d.data.value))

useHead({
  title: computed(() =>
    project.data.value ? `${project.data.value.name} — Switchyard` : 'Projet — Switchyard',
  ),
})

const nodeView = computed(() =>
  ready.value
    ? buildNodeView({
        path: path.data.value!,
        checks: checks.data.value!,
        integrations: integrations.data.value ?? [],
        connections: connections.data.value!,
      })
    : { statuses: {}, diagnostics: {} },
)
const projectPath = computed(() => toProjectPath(path.data.value ?? { nodes: [], edges: [] }))
const overview = computed(() => (project.data.value ? toOverview(project.data.value) : null))
const pathErrors = computed(() => validatePath(projectPath.value))

const selectedId = ref<string | null>(null)
const selectedNode = computed(
  () => projectPath.value.nodes.find((n) => n.id === selectedId.value) ?? null,
)

const editing = ref(false)
function onSaved(saved: ApiPath) {
  path.data.value = saved
  editing.value = false
}

async function onConnectionsChanged() {
  // A deleted connection detaches nodes, so the path is refetched along with the checks.
  await Promise.all([connections.refresh(), checks.refresh(), path.refresh()])
}

async function retry() {
  await Promise.all([...critical, integrations].map((d) => d.refresh()))
}

// Recursive timeout so the delay follows the data: fast while a connection awaits its first result.
let timer: ReturnType<typeof setTimeout> | undefined
let stopped = false
function scheduleRefresh() {
  if (stopped) return
  const delay = checksRefreshDelay(connections.data.value ?? [], checks.data.value ?? [])
  timer = setTimeout(async () => {
    if (document.visibilityState === 'visible' && ready.value) await checks.refresh()
    scheduleRefresh()
  }, delay)
}
onMounted(scheduleRefresh)
onBeforeUnmount(() => {
  stopped = true
  clearTimeout(timer)
})
</script>

<template>
  <div class="page">
    <DashboardBar :project="project.data.value?.name" />
    <main>
      <div v-if="notFound" class="notice" role="alert">
        <p>Projet introuvable.</p>
        <NuxtLink to="/dashboard">Retour à mes projets</NuxtLink>
      </div>
      <div v-else-if="loadError" class="notice error" role="alert">
        <p>{{ loadError.message || 'Impossible de charger ce projet.' }}</p>
        <button type="button" @click="retry">Réessayer</button>
      </div>
      <p v-else-if="!ready" class="notice" role="status">Chargement…</p>
      <template v-else-if="overview">
        <DashboardProjectHead
          :project="overview"
          :statuses="nodeView.statuses"
          :diagnostics="nodeView.diagnostics"
          :path="projectPath"
        />
        <p v-if="checks.error.value" class="stale" role="status">
          Les résultats n'ont pas pu être actualisés. Dernières données affichées.
        </p>

        <div v-if="!editing" class="toolbar">
          <button type="button" @click="editing = true">Modifier le chemin</button>
        </div>

        <DashboardPathEditor
          v-if="editing"
          :project-id="projectId"
          :path="path.data.value!"
          :connections="connections.data.value!"
          :integrations="integrations.data.value ?? []"
          @saved="onSaved"
          @cancel="editing = false"
        />
        <DashboardEmptyState
          v-else-if="projectPath.nodes.length === 0"
          title="Trace ta première ligne"
          description="Ajoute une connexion à l'un de tes outils, puis place-la sur le chemin : Switchyard vérifie chaque gare."
          :show-starters="false"
        >
          <template #actions>
            <a href="#connections" class="btn signal">Ajouter une connexion</a>
            <button type="button" class="btn outline" @click="editing = true">
              Modifier le chemin
            </button>
          </template>
        </DashboardEmptyState>
        <div v-else class="columns">
          <div class="main">
            <DashboardPathGraph
              :path="projectPath"
              :statuses="nodeView.statuses"
              :diagnostics="nodeView.diagnostics"
              :errors="pathErrors"
              :incident="null"
              :selected-id="selectedId"
              @select="selectedId = $event"
            />
          </div>
          <div class="side">
            <DashboardStationPanel
              v-if="selectedNode"
              :node="selectedNode"
              :status="nodeView.statuses[selectedNode.id] ?? 'unknown'"
              :diagnostic="nodeView.diagnostics[selectedNode.id]"
              :incident="null"
              @close="selectedId = null"
            />
            <DashboardOverviewPanel v-else :project="overview" :path="projectPath" />
          </div>
        </div>

        <section id="connections" class="section">
          <DashboardConnectionsPanel
            :project-id="projectId"
            :connections="connections.data.value!"
            :integrations="integrations.data.value ?? []"
            :checks="checks.data.value!"
            @changed="onConnectionsChanged"
          />
        </section>
        <section id="integrations" class="section">
          <DashboardIntegrationsGrid
            :integrations="integrations.data.value ?? undefined"
            :loading="integrations.status.value === 'pending'"
            :failed="!!integrations.error.value"
          />
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.page {
  min-height: 100vh;
  background: var(--paper);
  color: var(--dash-ink);
}
.notice {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  margin: 32px;
}
.notice p {
  margin: 0;
}
.notice.error {
  padding: 16px;
  border: 1px solid var(--status-bad);
  color: var(--status-bad-text);
}
.notice a,
.notice button {
  color: var(--prussian);
}
.stale {
  margin: 0;
  padding: 8px 32px;
  font-size: 13px;
  color: var(--status-warn-text);
}
.toolbar {
  display: flex;
  justify-content: flex-end;
  padding: 12px 32px;
  border-top: 1px solid var(--dash-line);
}
.toolbar button,
.btn {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 18px;
  border: 1px solid var(--prussian);
  border-radius: 0;
  background: transparent;
  color: var(--prussian);
  font-family: var(--font-mono);
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
}
.btn.signal {
  border-color: var(--signal);
  background: var(--signal);
  color: #fff;
  font-weight: 600;
}
.columns {
  display: flex;
  flex-wrap: wrap;
  border-top: 1px solid var(--dash-line);
}
.main {
  flex: 999 1 640px;
  min-width: 0;
  padding: 24px 32px;
  background: var(--paper);
}
.side {
  flex: 1 1 360px;
  max-width: 100%;
  padding: 24px;
  background: var(--dash-panel);
  border-left: 1px solid var(--dash-line);
}
.section {
  border-top: 1px solid var(--dash-line);
  background: var(--paper);
}
@media (max-width: 820px) {
  .main {
    padding: 20px;
  }
  .toolbar,
  .stale {
    padding-left: 20px;
    padding-right: 20px;
  }
  .side {
    border-left: 0;
    border-top: 1px solid var(--dash-line);
  }
}
</style>
