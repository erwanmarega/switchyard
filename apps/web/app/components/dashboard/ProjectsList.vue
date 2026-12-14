<script setup lang="ts">
import { computed, ref, watch } from 'vue'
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

const countLabel = computed(
  () => `${items.value.length} projet${items.value.length > 1 ? 's' : ''}`,
)
const lastCreated = computed(() =>
  items.value.reduce((latest, p) => (p.createdAt > latest ? p.createdAt : latest), ''),
)
const indexLabel = (i: number) => `VOIE ${String(i + 1).padStart(2, '0')}`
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
    <header class="band">
      <img
        class="band-img"
        src="/img/dash-band.webp"
        width="2400"
        height="520"
        alt=""
        aria-hidden="true"
        decoding="async"
      />
      <div class="band-shade" aria-hidden="true"></div>
      <div class="ht-screen" aria-hidden="true"></div>
      <div class="band-content">
        <div class="band-text">
          <p class="kicker m-intro" :style="{ '--d': 0 }">01 / Poste de contrôle</p>
          <h1 id="projects-title" class="m-intro" :style="{ '--d': 1 }">Tes projets</h1>
          <p class="board m-intro" :style="{ '--d': 2 }">
            <span class="cell">{{ countLabel }}</span>
            <span class="cell">Dernier créé le {{ formatDate(lastCreated) }}</span>
          </p>
        </div>
        <a href="#new-project" class="btn signal"><PixelIcon name="plus" />Nouveau projet</a>
      </div>
    </header>

    <ul class="list">
      <li v-for="(project, i) in items" :key="project.id" class="row">
        <span class="idx">{{ indexLabel(i) }}</span>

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
          <div class="buttons">
            <button type="submit" class="primary" :disabled="pending">Enregistrer</button>
            <button type="button" :disabled="pending" @click="reset">Annuler</button>
          </div>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
        </form>

        <div v-else-if="mode?.kind === 'delete' && mode.id === project.id" class="confirm">
          <p class="warn">
            Supprimer <strong>{{ project.name }}</strong> ? Ses connexions, son chemin et ses
            résultats de vérification seront supprimés définitivement.
          </p>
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
          <p v-if="error" class="error" role="alert">{{ error }}</p>
        </div>

        <template v-else>
          <NuxtLink :to="`/dashboard/${project.id}`" class="open">
            <span class="titles">
              <span class="name">{{ project.name }}</span>
              <span class="date">Créé le {{ formatDate(project.createdAt) }}</span>
            </span>
            <PixelIcon name="arrow" class="go" />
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

    <section id="new-project" class="new" aria-labelledby="new-project-title">
      <DashboardSectionHead
        title-id="new-project-title"
        index="02"
        label="Nouveau projet"
        title="Ajouter un projet"
      >
        Un projet regroupe les connexions à tes outils et le chemin qui les relie.
      </DashboardSectionHead>
      <DashboardProjectCreateForm @created="onCreated" />
    </section>
  </section>
</template>

<style scoped>
.projects {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--dash-line);
}
.band {
  position: relative;
  overflow: hidden;
  background: var(--prussian);
  color: var(--paper);
  --ht-fade: 70%;
}
.band-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: right center;
}
.band-shade {
  position: absolute;
  inset: 0;
  background: rgba(27, 58, 140, 0.3);
}
.band-content {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding: 48px 32px 28px;
}
.band-text {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.kicker {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  opacity: 0.8;
}
h1 {
  margin: 0;
  font-family: var(--font-pixel);
  font-size: clamp(40px, 5vw, 64px);
  font-weight: 400;
  line-height: 1.05;
  color: var(--paper);
}
.board {
  display: flex;
  flex-wrap: wrap;
  gap: 0;
  margin: 8px 0 0;
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.cell {
  padding: 8px 14px;
  border: 1px solid var(--line-light);
  background: rgba(11, 22, 64, 0.55);
}
.cell + .cell {
  margin-left: -1px;
}
.btn.signal {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border-color: var(--signal);
  border-radius: 0;
  background: var(--signal);
  color: #fff;
  font-family: var(--font-mono);
}
.list {
  margin: 32px 32px 0;
  padding: 0;
  list-style: none;
  border-top: 1px solid var(--dash-line);
}
.row {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 20px;
  padding: 0 12px;
  border-bottom: 1px solid var(--dash-line);
}
.row:hover {
  background: var(--dash-panel);
}
.idx {
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.08em;
  color: var(--dash-muted);
}
.open {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 44px;
  padding: 16px 0;
  color: var(--prussian);
  text-decoration: none;
}
.titles {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.name {
  font-family: var(--font-pixel);
  font-size: 24px;
  line-height: 1.15;
  overflow-wrap: anywhere;
}
.open:hover .name {
  text-decoration: underline;
}
.date {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--dash-muted);
}
.go {
  flex: none;
}
.edit,
.confirm {
  grid-column: 2 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  padding: 16px 0;
}
.edit .error,
.confirm .error {
  flex-basis: 100%;
}
.confirm .warn {
  flex: 1 1 320px;
  padding-left: 12px;
  border-left: 2px solid var(--status-bad-text);
}
label {
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--dash-muted);
}
input {
  flex: 1 1 200px;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid rgba(27, 58, 140, 0.35);
  border-radius: 0;
  background: #fff;
  color: var(--dash-ink);
  font-family: var(--font-mono);
  font-size: 14px;
}
input:focus {
  border-color: var(--prussian);
}
input[aria-invalid='true'] {
  border-color: var(--status-bad-text);
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
button {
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
.new {
  margin-top: 32px;
  padding: 32px;
  border-top: 1px solid var(--dash-line);
  background: var(--dash-panel);
}
@media (max-width: 820px) {
  .band-content {
    padding: 32px 20px 24px;
  }
  .list {
    margin: 20px 20px 0;
  }
  .row {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 0;
    padding: 12px 0;
  }
  .row > .idx {
    padding-top: 4px;
  }
  .row > .open {
    padding: 6px 0 10px;
  }
  .edit,
  .confirm {
    grid-column: 1;
    padding: 10px 0 4px;
  }
  .row > .buttons {
    padding-bottom: 4px;
  }
  .new {
    margin-top: 20px;
    padding: 20px;
  }
}
</style>
