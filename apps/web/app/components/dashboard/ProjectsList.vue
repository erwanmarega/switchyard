<script setup lang="ts">
import { ref, watch } from 'vue'
import { ApiError, issuesByField, useApi } from '~/composables/useApi'
import type { ApiProject } from '~/utils/api-types'
import { NAME_TAKEN_MESSAGE, projectNameError } from '~/utils/project-name'

const props = defineProps<{ projects: ApiProject[] }>()
const emit = defineEmits<{ changed: [projects: ApiProject[]] }>()

const api = useApi()
const items = ref<ApiProject[]>([...props.projects])
watch(
  () => props.projects,
  (next) => {
    items.value = [...next]
  },
)

type Mode = { kind: 'rename'; id: string } | { kind: 'delete'; id: string } | null
const mode = ref<Mode>(null)
const draft = ref('')
const error = ref('')
const pending = ref(false)

function commit(next: ApiProject[]) {
  items.value = next
  emit('changed', next)
}

function reset() {
  mode.value = null
  error.value = ''
}

function onCreated(project: ApiProject) {
  commit([...items.value, project])
}

function startRename(project: ApiProject) {
  mode.value = { kind: 'rename', id: project.id }
  draft.value = project.name
  error.value = ''
}

function startDelete(project: ApiProject) {
  mode.value = { kind: 'delete', id: project.id }
  error.value = ''
}

function describe(err: unknown, conflict?: string): string {
  if (!(err instanceof ApiError)) return 'Une erreur est survenue.'
  if (err.status === 409 && conflict) return conflict
  return issuesByField(err.issues).name ?? err.message
}

async function submitRename(project: ApiProject) {
  if (pending.value) return
  const invalid = projectNameError(draft.value)
  if (invalid) {
    error.value = invalid
    return
  }
  pending.value = true
  error.value = ''
  try {
    const updated = await api.renameProject(project.id, draft.value.trim())
    commit(items.value.map((p) => (p.id === updated.id ? updated : p)))
    reset()
  } catch (err) {
    error.value = describe(err, NAME_TAKEN_MESSAGE)
  } finally {
    pending.value = false
  }
}

async function confirmDelete(project: ApiProject) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  try {
    await api.deleteProject(project.id)
    commit(items.value.filter((p) => p.id !== project.id))
    reset()
  } catch (err) {
    // A project already gone is the outcome the visitor asked for.
    if (err instanceof ApiError && err.status === 404) {
      commit(items.value.filter((p) => p.id !== project.id))
      reset()
    } else {
      error.value = describe(err)
    }
  } finally {
    pending.value = false
  }
}

const formatDate = (iso: string) => new Date(iso).toLocaleDateString('fr-FR')
</script>

<template>
  <DashboardEmptyState
    v-if="items.length === 0"
    title="Crée ton premier projet"
    description="Un projet regroupe les connexions à tes outils et le chemin qui les relie. Donne-lui un nom pour commencer."
    :show-starters="false"
  >
    <template #actions>
      <DashboardProjectCreateForm @created="onCreated" />
    </template>
  </DashboardEmptyState>

  <section v-else class="projects" aria-labelledby="projects-title">
    <header class="head">
      <p class="label">01 / Projets</p>
      <h1 id="projects-title">Tes projets</h1>
    </header>

    <ul class="grid">
      <li v-for="project in items" :key="project.id" class="card">
        <form
          v-if="mode?.kind === 'rename' && mode.id === project.id"
          class="edit"
          novalidate
          @submit.prevent="submitRename(project)"
        >
          <label :for="`rename-${project.id}`">Nouveau nom</label>
          <input
            :id="`rename-${project.id}`"
            v-model="draft"
            type="text"
            autocomplete="off"
            :aria-invalid="error ? 'true' : undefined"
          />
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <div class="buttons">
            <button type="submit" class="primary" :disabled="pending">Enregistrer</button>
            <button type="button" :disabled="pending" @click="reset">Annuler</button>
          </div>
        </form>

        <div v-else-if="mode?.kind === 'delete' && mode.id === project.id" class="confirm">
          <p class="warn">
            Supprimer <strong>{{ project.name }}</strong> ? Ses connexions, son chemin et ses
            résultats de vérification seront supprimés définitivement.
          </p>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <div class="buttons">
            <button
              type="button"
              class="danger"
              :disabled="pending"
              @click="confirmDelete(project)"
            >
              Oui, supprimer
            </button>
            <button type="button" :disabled="pending" @click="reset">Annuler</button>
          </div>
        </div>

        <template v-else>
          <NuxtLink :to="`/dashboard/${project.id}`" class="open">
            <span class="name">{{ project.name }}</span>
            <span class="date">Créé le {{ formatDate(project.createdAt) }}</span>
          </NuxtLink>
          <div class="buttons">
            <button
              type="button"
              :aria-label="`Renommer ${project.name}`"
              @click="startRename(project)"
            >
              Renommer
            </button>
            <button
              type="button"
              :aria-label="`Supprimer ${project.name}`"
              @click="startDelete(project)"
            >
              Supprimer
            </button>
          </div>
        </template>
      </li>
    </ul>

    <div class="new">
      <h2>Nouveau projet</h2>
      <DashboardProjectCreateForm @created="onCreated" />
    </div>
  </section>
</template>

<style scoped>
.projects {
  display: flex;
  flex-direction: column;
  gap: 28px;
  padding: 32px;
  border-top: 1px solid var(--dash-line);
}
.label {
  margin: 0 0 6px;
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--dash-muted);
}
h1 {
  font-size: 36px;
  line-height: 1.1;
}
h2 {
  margin: 0 0 12px;
  font-size: 20px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.card {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  padding: 18px;
  border: 1px solid var(--dash-line);
  background: var(--dash-panel);
}
.open {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 44px;
  color: var(--prussian);
  text-decoration: none;
}
.name {
  font-family: var(--font-mono);
  font-size: 18px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.date {
  font-size: 13px;
  color: var(--dash-muted);
}
.edit,
.confirm {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
label {
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--dash-muted);
}
input {
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--prussian);
  border-radius: 0;
  background: var(--paper);
  color: var(--dash-ink);
  font-family: var(--font-mono);
  font-size: 14px;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
button {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--prussian);
  border-radius: 0;
  background: transparent;
  color: var(--prussian);
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
button:hover {
  background: var(--paper);
}
button.primary {
  border-color: var(--signal);
  background: var(--signal);
  color: #fff;
}
button.danger {
  border-color: var(--status-bad-text);
  background: var(--status-bad-text);
  color: #fff;
}
button:disabled {
  opacity: 0.6;
  cursor: progress;
}
.warn {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
}
.error {
  margin: 0;
  font-size: 14px;
  color: var(--status-bad-text);
}
@media (max-width: 820px) {
  .projects {
    padding: 20px;
  }
}
</style>
