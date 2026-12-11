<script setup lang="ts">
import { computed, reactive, ref, useId } from 'vue'
import { validatePath } from '@switchyard/plugin-sdk'
import { ApiError, useApi } from '~/composables/useApi'
import type {
  ApiConnection,
  ApiIntegration,
  ApiIssue,
  ApiPath,
  ApiPathEdge,
  ApiPathNode,
} from '~/utils/api-types'

const MAX_NODES = 200
const MAX_EDGES = 500
const LABEL_MAX = 100
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/
const EXTRA_TYPES = ['domaine', 'cloudflare', 'supabase', 'stripe', 'resend']

const props = defineProps<{
  projectId: string
  path: ApiPath
  connections: ApiConnection[]
  integrations: ApiIntegration[]
}>()

const emit = defineEmits<{ saved: [path: ApiPath]; cancel: [] }>()

const api = useApi()
const uid = useId()
const listId = `${uid}-types`

// Deep-copied draft: the parent's path is only replaced once the save succeeds.
const nodes = reactive<ApiPathNode[]>(props.path.nodes.map((n) => ({ ...n })))
const edges = reactive<ApiPathEdge[]>(props.path.edges.map((e) => ({ ...e })))

const problems = ref<ApiIssue[]>([])
const pending = ref(false)

const typeSuggestions = computed(() => [
  ...new Set([...props.integrations.map((i) => i.id), ...EXTRA_TYPES]),
])

const nodeName = (n: ApiPathNode, i: number) => n.label.trim() || `Gare ${i + 1}`

function addNode() {
  if (nodes.length >= MAX_NODES) return
  nodes.push({ id: crypto.randomUUID(), integrationId: '', label: '', connectionId: null })
}

function removeNode(id: string) {
  const index = nodes.findIndex((n) => n.id === id)
  if (index === -1) return
  nodes.splice(index, 1)
  for (let i = edges.length - 1; i >= 0; i--) {
    if (edges[i]!.from === id || edges[i]!.to === id) edges.splice(i, 1)
  }
}

function setConnection(node: ApiPathNode, connectionId: string) {
  const connection = props.connections.find((c) => c.id === connectionId)
  if (!connection) {
    node.connectionId = null
    return
  }
  node.connectionId = connection.id
  node.integrationId = connection.integrationId
}

function addEdge() {
  if (edges.length >= MAX_EDGES || nodes.length < 2) return
  edges.push({ id: crypto.randomUUID(), from: nodes[0]!.id, to: nodes[1]!.id })
}

function removeEdge(id: string) {
  const index = edges.findIndex((e) => e.id === id)
  if (index !== -1) edges.splice(index, 1)
}

function buildPayload(): ApiPath {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      integrationId: n.integrationId.trim(),
      label: n.label.trim(),
      connectionId: n.connectionId,
    })),
    edges: edges.map((e) => {
      const label = e.label?.trim()
      return { id: e.id, from: e.from, to: e.to, ...(label ? { label } : {}) }
    }),
  }
}

function validate(payload: ApiPath): ApiIssue[] {
  const out: ApiIssue[] = []
  payload.nodes.forEach((n, i) => {
    if (!n.label)
      out.push({ path: `nodes.${i}.label`, message: `Gare ${i + 1} : le nom est requis.` })
    else if (n.label.length > LABEL_MAX)
      out.push({
        path: `nodes.${i}.label`,
        message: `Gare ${i + 1} : ${LABEL_MAX} caractères maximum.`,
      })
    if (!n.connectionId && !SLUG.test(n.integrationId)) {
      out.push({
        path: `nodes.${i}.integrationId`,
        message: `Gare ${i + 1} : le type doit être un identifiant en minuscules (a-z, 0-9, tirets).`,
      })
    }
  })
  const seen = new Set<string>()
  payload.edges.forEach((e, i) => {
    const at = `Voie ${i + 1}`
    if (!e.from || !e.to) {
      out.push({ path: `edges.${i}.from`, message: `${at} : choisis les deux gares.` })
      return
    }
    if (e.from === e.to) {
      out.push({
        path: `edges.${i}.to`,
        message: `${at} : une voie ne peut pas boucler sur une gare.`,
      })
    }
    const key = `${e.from}\u0000${e.to}`
    if (seen.has(key)) {
      out.push({ path: `edges.${i}.to`, message: `${at} : cette voie existe déjà.` })
    }
    seen.add(key)
    if (e.label && e.label.length > LABEL_MAX) {
      out.push({ path: `edges.${i}.label`, message: `${at} : ${LABEL_MAX} caractères maximum.` })
    }
  })
  for (const message of validatePath(payload)) {
    out.push({ path: '', message: `Chemin invalide : ${message}` })
  }
  return out
}

const hasProblem = (prefix: string) => problems.value.some((p) => p.path.startsWith(prefix))

async function onSave() {
  if (pending.value) return
  const payload = buildPayload()
  problems.value = validate(payload)
  if (problems.value.length > 0) return
  pending.value = true
  try {
    const saved = await api.savePath(props.projectId, payload)
    emit('saved', saved)
  } catch (err) {
    problems.value =
      err instanceof ApiError
        ? [{ path: '', message: err.message }, ...err.issues]
        : [{ path: '', message: 'Une erreur est survenue.' }]
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <form class="editor" novalidate @submit.prevent="onSave">
    <section aria-labelledby="stations-title">
      <header class="head">
        <h2 id="stations-title">Gares</h2>
        <span class="count">{{ nodes.length }} / {{ MAX_NODES }}</span>
      </header>
      <p v-if="nodes.length === 0" class="hint">Aucune gare : ajoutes-en une pour commencer.</p>
      <ul class="rows">
        <li
          v-for="(n, i) in nodes"
          :key="n.id"
          class="row"
          :class="{ bad: hasProblem(`nodes.${i}.`) }"
          data-test="node-row"
        >
          <div class="field">
            <label :for="`${uid}-n-${n.id}-label`">Nom de la gare</label>
            <input
              :id="`${uid}-n-${n.id}-label`"
              v-model="n.label"
              type="text"
              data-test="node-label"
              autocomplete="off"
              :maxlength="LABEL_MAX"
              :disabled="pending"
              :aria-invalid="hasProblem(`nodes.${i}.label`) ? 'true' : undefined"
            />
          </div>
          <div class="field">
            <label :for="`${uid}-n-${n.id}-conn`">Connexion</label>
            <select
              :id="`${uid}-n-${n.id}-conn`"
              data-test="node-connection"
              :value="n.connectionId ?? ''"
              :disabled="pending"
              @change="setConnection(n, ($event.target as HTMLSelectElement).value)"
            >
              <option value="">Aucune</option>
              <option v-for="c in connections" :key="c.id" :value="c.id">{{ c.label }}</option>
            </select>
          </div>
          <div v-if="!n.connectionId" class="field">
            <label :for="`${uid}-n-${n.id}-type`">Type</label>
            <input
              :id="`${uid}-n-${n.id}-type`"
              v-model="n.integrationId"
              type="text"
              data-test="node-type"
              autocomplete="off"
              spellcheck="false"
              :list="listId"
              :disabled="pending"
              :aria-invalid="hasProblem(`nodes.${i}.integrationId`) ? 'true' : undefined"
            />
          </div>
          <button
            type="button"
            class="btn outline"
            data-test="remove-node"
            :disabled="pending"
            :aria-label="`Supprimer la gare ${nodeName(n, i)}`"
            @click="removeNode(n.id)"
          >
            Supprimer
          </button>
        </li>
      </ul>
      <datalist :id="listId">
        <option v-for="t in typeSuggestions" :key="t" :value="t"></option>
      </datalist>
      <button
        type="button"
        class="btn outline"
        data-test="add-node"
        :disabled="pending || nodes.length >= MAX_NODES"
        @click="addNode"
      >
        Ajouter une gare
      </button>
    </section>

    <section aria-labelledby="tracks-title">
      <header class="head">
        <h2 id="tracks-title">Voies</h2>
        <span class="count">{{ edges.length }} / {{ MAX_EDGES }}</span>
      </header>
      <p v-if="edges.length === 0" class="hint">Aucune voie entre les gares.</p>
      <ul class="rows">
        <li
          v-for="(e, i) in edges"
          :key="e.id"
          class="row"
          :class="{ bad: hasProblem(`edges.${i}.`) }"
          data-test="edge-row"
        >
          <div class="field">
            <label :for="`${uid}-e-${e.id}-from`">De</label>
            <select
              :id="`${uid}-e-${e.id}-from`"
              v-model="e.from"
              data-test="edge-from"
              :disabled="pending"
            >
              <option v-for="(n, j) in nodes" :key="n.id" :value="n.id">
                {{ nodeName(n, j) }}
              </option>
            </select>
          </div>
          <div class="field">
            <label :for="`${uid}-e-${e.id}-to`">Vers</label>
            <select
              :id="`${uid}-e-${e.id}-to`"
              v-model="e.to"
              data-test="edge-to"
              :disabled="pending"
            >
              <option v-for="(n, j) in nodes" :key="n.id" :value="n.id">
                {{ nodeName(n, j) }}
              </option>
            </select>
          </div>
          <div class="field">
            <label :for="`${uid}-e-${e.id}-label`">Libellé (facultatif)</label>
            <input
              :id="`${uid}-e-${e.id}-label`"
              v-model="e.label"
              type="text"
              data-test="edge-label"
              autocomplete="off"
              :maxlength="LABEL_MAX"
              :disabled="pending"
            />
          </div>
          <button
            type="button"
            class="btn outline"
            data-test="remove-edge"
            :disabled="pending"
            :aria-label="`Supprimer la voie ${i + 1}`"
            @click="removeEdge(e.id)"
          >
            Supprimer
          </button>
        </li>
      </ul>
      <button
        type="button"
        class="btn outline"
        data-test="add-edge"
        :disabled="pending || edges.length >= MAX_EDGES || nodes.length < 2"
        @click="addEdge"
      >
        Ajouter une voie
      </button>
    </section>

    <div role="alert" data-test="problems">
      <ul v-if="problems.length" class="problems">
        <li v-for="(p, i) in problems" :key="i">{{ p.message }}</li>
      </ul>
    </div>

    <div class="actions">
      <button class="btn btn-dark" type="submit" data-test="save" :disabled="pending">
        {{ pending ? 'Enregistrement…' : 'Enregistrer' }}
      </button>
      <button
        class="btn outline"
        type="button"
        data-test="cancel"
        :disabled="pending"
        @click="emit('cancel')"
      >
        Annuler
      </button>
    </div>
  </form>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  gap: 28px;
  padding: 24px;
  border: 1px solid var(--dash-line);
  background: var(--paper);
  color: var(--dash-ink);
}
section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
h2 {
  font-size: 26px;
}
.count {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--dash-muted);
}
.hint {
  font-size: 13px;
  color: var(--dash-muted);
}
.rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--dash-line);
  background: #fff;
}
.row.bad {
  border-color: var(--status-bad);
}
.field {
  display: flex;
  flex: 1 1 160px;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
label {
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
input,
select {
  font-family: var(--font-sans);
  font-size: 15px;
  padding: 8px 10px;
  color: var(--navy-ink);
  background: #fff;
  border: 1px solid var(--prussian);
  border-radius: 0;
}
input[aria-invalid='true'] {
  border-color: var(--status-bad);
}
.problems {
  margin: 0;
  padding-left: 18px;
  font-size: 14px;
  font-weight: 500;
  color: var(--status-bad-text);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.outline {
  border-color: var(--prussian);
  background: transparent;
  color: var(--prussian);
}
.row .btn,
section > .btn {
  align-self: flex-start;
}
.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.btn:focus-visible {
  outline-color: var(--signal);
}
</style>
