<script setup lang="ts">
import { computed, ref } from 'vue'
import ConnectionForm from '~/components/dashboard/ConnectionForm.vue'
import SectionHead from '~/components/dashboard/SectionHead.vue'
import { ApiError, issuesByField, useApi } from '~/composables/useApi'
import type {
  ApiCheckResult,
  ApiConnection,
  ApiIntegration,
  CreateConnectionBody,
  UpdateConnectionBody,
} from '~/utils/api-types'
import { worstStatus } from '~/utils/check-status'
import { STATUS_LABELS, STATUS_TEXT_VARS, STATUS_VARS } from '~/utils/to-flow'

const props = defineProps<{
  projectId: string
  connections: ApiConnection[]
  integrations: ApiIntegration[]
  checks: ApiCheckResult[]
}>()

const emit = defineEmits<{ changed: [] }>()

const api = useApi()

type Editing = { kind: 'create' } | { kind: 'rename' | 'credentials'; id: string }

const editing = ref<Editing | null>(null)
const confirmingId = ref<string | null>(null)
const pending = ref(false)
const fieldErrors = ref<Record<string, string>>({})
const formError = ref('')
const listError = ref('')

const integrationName = (id: string) => props.integrations.find((i) => i.id === id)?.name ?? id

function statusOf(connection: ApiConnection) {
  const results = props.checks.filter((c) => c.connectionId === connection.id)
  if (results.length === 0) return null
  return worstStatus(results.map((r) => r.status))
}

function configEntries(connection: ApiConnection) {
  const integration = props.integrations.find((i) => i.id === connection.integrationId)
  const labelOf = (key: string) =>
    integration?.credentialsSchema.find((f) => f.key === key)?.label ?? key
  return Object.entries(connection.config).map(([key, value]) => ({
    key,
    label: labelOf(key),
    value,
  }))
}

function secretEntries(connection: ApiConnection) {
  const integration = props.integrations.find((i) => i.id === connection.integrationId)
  return connection.secretFields.map((key) => ({
    key,
    label: integration?.credentialsSchema.find((f) => f.key === key)?.label ?? key,
  }))
}

const editingConnection = computed(() =>
  editing.value && editing.value.kind !== 'create'
    ? props.connections.find((c) => c.id === (editing.value as { id: string }).id)
    : undefined,
)

function resetErrors() {
  fieldErrors.value = {}
  formError.value = ''
  listError.value = ''
}

function startEdit(next: Editing) {
  resetErrors()
  confirmingId.value = null
  editing.value = next
}

function closeForm() {
  editing.value = null
  resetErrors()
}

function showFormError(err: unknown) {
  if (err instanceof ApiError) {
    const errors = issuesByField(err.issues, 'credentials.')
    const label = issuesByField(err.issues, '').label
    if (label) errors.label = label
    fieldErrors.value = errors
    formError.value = err.message
  } else {
    formError.value = 'Une erreur est survenue.'
  }
}

async function onSubmit(body: CreateConnectionBody | UpdateConnectionBody) {
  const current = editing.value
  if (!current || pending.value) return
  resetErrors()
  pending.value = true
  try {
    if (current.kind === 'create') {
      await api.createConnection(props.projectId, body as CreateConnectionBody)
    } else {
      await api.updateConnection(props.projectId, current.id, body as UpdateConnectionBody)
    }
    editing.value = null
    emit('changed')
  } catch (err) {
    showFormError(err)
  } finally {
    pending.value = false
  }
}

async function onDelete(connection: ApiConnection) {
  if (pending.value) return
  resetErrors()
  pending.value = true
  try {
    await api.deleteConnection(props.projectId, connection.id)
    confirmingId.value = null
    emit('changed')
  } catch (err) {
    listError.value = err instanceof ApiError ? err.message : 'Une erreur est survenue.'
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <section class="panel" aria-labelledby="connections-title">
    <SectionHead
      title-id="connections-title"
      index="02"
      label="Connexions"
      title="Tes outils connectés"
    >
      <template #actions>
        <button
          type="button"
          class="btn signal"
          data-test="add"
          :disabled="pending || integrations.length === 0 || editing?.kind === 'create'"
          @click="startEdit({ kind: 'create' })"
        >
          <PixelIcon name="plus" />Ajouter une connexion
        </button>
      </template>
    </SectionHead>
    <p v-if="integrations.length === 0" class="hint" data-test="no-integrations">
      Aucune intégration disponible pour le moment.
    </p>

    <ConnectionForm
      v-if="editing?.kind === 'create'"
      :integrations="integrations"
      mode="create"
      :pending="pending"
      :errors="fieldErrors"
      :form-error="formError"
      @submit="onSubmit"
      @cancel="closeForm"
    />

    <p v-if="listError" class="error" role="alert" data-test="list-error">{{ listError }}</p>

    <p v-if="connections.length === 0 && editing?.kind !== 'create'" class="hint">
      Aucune connexion pour ce projet.
    </p>

    <ul v-if="connections.length" class="list">
      <li v-for="c in connections" :key="c.id" class="item" :data-test="`connection-${c.id}`">
        <div class="row">
          <div class="id">
            <h3>{{ c.label }}</h3>
            <p class="integration mono-label">{{ integrationName(c.integrationId) }}</p>
          </div>
          <span
            class="pill"
            data-test="status"
            :style="{ color: STATUS_TEXT_VARS[statusOf(c) ?? 'unknown'] }"
          >
            <span v-if="!statusOf(c)" class="loader" data-test="status-loader" aria-hidden="true">
              <span></span><span></span><span></span>
            </span>
            <span
              v-else
              class="dot"
              :style="{ background: STATUS_VARS[statusOf(c)!] }"
              aria-hidden="true"
            ></span>
            {{ statusOf(c) ? STATUS_LABELS[statusOf(c)!] : 'En attente'
            }}<span v-if="!statusOf(c)" class="sr-only"> (vérification en cours)</span>
          </span>
        </div>

        <dl class="values">
          <template v-for="e in configEntries(c)" :key="`cfg-${e.key}`">
            <dt>{{ e.label }}</dt>
            <dd>{{ e.value }}</dd>
          </template>
          <template v-for="s in secretEntries(c)" :key="`sec-${s.key}`">
            <dt>{{ s.label }}</dt>
            <dd>•••• (enregistré)</dd>
          </template>
        </dl>

        <ConnectionForm
          v-if="editing && editing.kind !== 'create' && editing.id === c.id && editingConnection"
          :integrations="integrations"
          :mode="editing.kind"
          :connection="editingConnection"
          :pending="pending"
          :errors="fieldErrors"
          :form-error="formError"
          @submit="onSubmit"
          @cancel="closeForm"
        />

        <div v-else-if="confirmingId === c.id" class="confirm" role="group">
          <p>Supprimer « {{ c.label }} » ? Cette action est définitive.</p>
          <button
            type="button"
            class="btn danger"
            data-test="confirm-delete"
            :disabled="pending"
            @click="onDelete(c)"
          >
            Confirmer la suppression
          </button>
          <button
            type="button"
            class="btn outline"
            data-test="cancel-delete"
            :disabled="pending"
            @click="confirmingId = null"
          >
            Annuler
          </button>
        </div>

        <div v-else class="actions">
          <button
            type="button"
            class="btn outline"
            data-test="rename"
            :disabled="pending"
            @click="startEdit({ kind: 'rename', id: c.id })"
          >
            Renommer
          </button>
          <button
            type="button"
            class="btn outline"
            data-test="credentials"
            :disabled="pending"
            @click="startEdit({ kind: 'credentials', id: c.id })"
          >
            Remplacer les identifiants
          </button>
          <button
            type="button"
            class="btn outline"
            data-test="delete"
            :disabled="pending"
            @click="((confirmingId = c.id), (editing = null), resetErrors())"
          >
            Supprimer
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--dash-ink);
}
.panel > :deep(.section-head) {
  margin-bottom: 8px;
}
h3 {
  font-size: 22px;
  color: var(--prussian);
  overflow-wrap: anywhere;
}
.hint {
  font-size: 13px;
  color: var(--dash-muted);
}
.error {
  padding: 12px 16px;
  border-left: 2px solid var(--status-bad);
  font-size: 14px;
  font-weight: 500;
  color: var(--status-bad-text);
}
.list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.item {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px;
  border: 1px solid var(--dash-line);
  background: var(--paper);
}
.row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.id {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.integration {
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--dash-muted);
}
.pill {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.dot {
  width: 8px;
  height: 8px;
}
.loader {
  display: inline-flex;
  gap: 2px;
}
.loader span {
  width: 4px;
  height: 8px;
  background: var(--dash-muted);
  opacity: 0.25;
  animation: loader-step 1.2s steps(1, end) infinite;
}
.loader span:nth-child(2) {
  animation-delay: 0.4s;
}
.loader span:nth-child(3) {
  animation-delay: 0.8s;
}
@keyframes loader-step {
  0% {
    opacity: 1;
    background: var(--prussian);
  }
  33%,
  100% {
    opacity: 0.25;
    background: var(--dash-muted);
  }
}
@media (prefers-reduced-motion: reduce) {
  .loader span {
    animation: none;
    opacity: 1;
  }
}
.values {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 0;
  margin: 0;
  border-top: 1px solid var(--dash-line);
  font-family: var(--font-mono);
  font-size: 12px;
}
.values dt,
.values dd {
  padding: 8px 0;
  border-bottom: 1px solid var(--dash-line);
}
.values dt {
  padding-right: 24px;
  color: var(--dash-muted);
}
.values dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.actions,
.confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.confirm p {
  flex-basis: 100%;
  font-size: 14px;
}
.btn {
  border: 1px solid var(--prussian);
  background: transparent;
  color: var(--prussian);
}
.actions .btn,
.confirm .btn {
  padding: 9px 12px;
  font-size: 12px;
}
.btn.signal {
  min-height: 44px;
  border-color: var(--signal);
  background: var(--signal);
  color: #fff;
}
.btn.danger {
  border-color: var(--status-bad);
  background: var(--status-bad);
  color: #fff;
}
.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.btn:focus-visible {
  outline-color: var(--signal);
}
@media (max-width: 600px) {
  .row {
    flex-direction: column;
  }
}
</style>
