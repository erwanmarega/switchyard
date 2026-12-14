<script setup lang="ts">
import { computed, reactive, ref, useId, watch } from 'vue'
import FieldHelp from '~/components/dashboard/FieldHelp.vue'
import type {
  ApiConnection,
  ApiCredentialField,
  ApiIntegration,
  CreateConnectionBody,
  UpdateConnectionBody,
} from '~/utils/api-types'

const LABEL_MAX = 100

const props = defineProps<{
  integrations: ApiIntegration[]
  mode: 'create' | 'rename' | 'credentials'
  connection?: ApiConnection
  pending?: boolean
  errors?: Record<string, string>
  formError?: string
}>()

const emit = defineEmits<{
  submit: [body: CreateConnectionBody | UpdateConnectionBody]
  cancel: []
}>()

const uid = useId()
const fieldId = (key: string) => `${uid}-${key}`

const integrationId = ref(
  props.mode === 'create'
    ? (props.integrations[0]?.id ?? '')
    : (props.connection?.integrationId ?? ''),
)
const label = ref(props.connection?.label ?? '')
const values = reactive<Record<string, string>>({})
const localErrors = reactive<Record<string, string>>({})

const integration = computed(() => props.integrations.find((i) => i.id === integrationId.value))
const fields = computed<ApiCredentialField[]>(() => {
  if (props.mode === 'rename') return []
  return integration.value?.credentialsSchema ?? []
})
const showLabel = computed(() => props.mode !== 'credentials')

function resetValues() {
  for (const key of Object.keys(values)) delete values[key]
  for (const key of Object.keys(localErrors)) delete localErrors[key]
  for (const f of fields.value) {
    // Secrets are never pre-filled; non-secret fields may reuse the stored config.
    values[f.key] =
      props.mode === 'credentials' && !f.secret ? (props.connection?.config[f.key] ?? '') : ''
  }
}
resetValues()
watch(integrationId, resetValues)

const LABEL_HELP = "Un nom libre pour t'y retrouver, par exemple Portfolio prod."
const openHelp = reactive<Record<string, boolean>>({})
const helpId = (key: string) => `${fieldId(key)}-help`
watch(integrationId, () => {
  for (const key of Object.keys(openHelp)) delete openHelp[key]
})

const errorOf = (key: string) => localErrors[key] ?? props.errors?.[key]
// A secret already stored may be left empty when replacing credentials: it is kept as is.
const keepsStoredSecret = (f: ApiCredentialField) =>
  props.mode === 'credentials' && f.secret && !!props.connection?.secretFields.includes(f.key)
const describedBy = (f: ApiCredentialField | string) => {
  const key = typeof f === 'string' ? f : f.key
  const ids = [
    openHelp[key] ? helpId(key) : '',
    typeof f !== 'string' && keepsStoredSecret(f) ? `${fieldId(key)}-hint` : '',
    errorOf(key) ? `${fieldId(key)}-error` : '',
  ].filter(Boolean)
  return ids.length ? ids.join(' ') : undefined
}

function matchesPattern(pattern: string, value: string): boolean {
  try {
    return new RegExp(`^(?:${pattern})$`, 'u').test(value)
  } catch {
    // An unusable pattern must not block the user; the server validates anyway.
    return true
  }
}

function onSubmit() {
  if (props.pending) return
  for (const key of Object.keys(localErrors)) delete localErrors[key]

  const trimmedLabel = label.value.trim()
  if (showLabel.value) {
    if (!trimmedLabel) localErrors.label = 'Champ requis.'
    else if (trimmedLabel.length > LABEL_MAX) localErrors.label = `${LABEL_MAX} caractères maximum.`
  }

  const credentials: Record<string, string> = {}
  for (const f of fields.value) {
    const value = (values[f.key] ?? '').trim()
    if (!value) {
      if (!f.optional && !keepsStoredSecret(f)) localErrors[f.key] = 'Champ requis.'
      continue
    }
    if (f.pattern && !matchesPattern(f.pattern, value)) {
      localErrors[f.key] = 'Format invalide.'
      continue
    }
    credentials[f.key] = value
  }

  if (props.mode === 'create' && !integration.value) localErrors.integrationId = 'Champ requis.'
  if (Object.keys(localErrors).length > 0) return

  if (props.mode === 'rename') emit('submit', { label: trimmedLabel })
  else if (props.mode === 'credentials') emit('submit', { credentials })
  else emit('submit', { integrationId: integrationId.value, label: trimmedLabel, credentials })
}

const submitText = computed(() => {
  if (props.pending) return 'Veuillez patienter…'
  if (props.mode === 'create') return 'Ajouter'
  if (props.mode === 'rename') return 'Renommer'
  return 'Remplacer les identifiants'
})
</script>

<template>
  <form class="form" novalidate @submit.prevent="onSubmit">
    <div v-if="mode === 'create'" class="field">
      <label :for="fieldId('integration')">Outil</label>
      <select
        :id="fieldId('integration')"
        v-model="integrationId"
        name="integrationId"
        :disabled="pending"
        :aria-invalid="errorOf('integrationId') ? 'true' : undefined"
        :aria-describedby="describedBy('integrationId')"
      >
        <option v-for="i in integrations" :key="i.id" :value="i.id">{{ i.name }}</option>
      </select>
      <p v-if="errorOf('integrationId')" :id="`${fieldId('integrationId')}-error`" class="error">
        {{ errorOf('integrationId') }}
      </p>
    </div>

    <div v-if="showLabel" class="field">
      <FieldHelp
        v-model:open="openHelp.label"
        :panel-id="helpId('label')"
        name="Nom de la connexion"
        :text="LABEL_HELP"
      >
        <label :for="fieldId('label')">Nom de la connexion</label>
      </FieldHelp>
      <input
        :id="fieldId('label')"
        v-model="label"
        type="text"
        name="label"
        autocomplete="off"
        :maxlength="LABEL_MAX"
        :disabled="pending"
        :aria-invalid="errorOf('label') ? 'true' : undefined"
        :aria-describedby="describedBy('label')"
      />
      <p v-if="errorOf('label')" :id="`${fieldId('label')}-error`" class="error">
        {{ errorOf('label') }}
      </p>
    </div>

    <p v-if="mode === 'credentials'" class="note">
      Les champs non secrets sont remplacés ; un secret laissé vide reste inchangé.
    </p>

    <div v-for="f in fields" :key="`${integrationId}-${f.key}`" class="field">
      <FieldHelp
        v-model:open="openHelp[f.key]"
        :panel-id="helpId(f.key)"
        :name="f.label"
        :text="f.help"
        :url="f.helpUrl"
      >
        <label :for="fieldId(f.key)">
          {{ f.label }}<span v-if="f.optional" class="optional"> (facultatif)</span>
        </label>
      </FieldHelp>
      <input
        :id="fieldId(f.key)"
        v-model="values[f.key]"
        :type="f.secret ? 'password' : 'text'"
        :name="f.key"
        :autocomplete="f.secret ? 'off' : undefined"
        :spellcheck="f.secret ? 'false' : undefined"
        :disabled="pending"
        :aria-invalid="errorOf(f.key) ? 'true' : undefined"
        :aria-describedby="describedBy(f)"
      />
      <p v-if="keepsStoredSecret(f)" :id="`${fieldId(f.key)}-hint`" class="note">
        Laisser vide pour conserver la valeur enregistrée.
      </p>
      <p v-if="errorOf(f.key)" :id="`${fieldId(f.key)}-error`" class="error">
        {{ errorOf(f.key) }}
      </p>
    </div>

    <p v-if="formError" class="error form-error" role="alert">{{ formError }}</p>

    <div class="actions">
      <button class="btn btn-dark" type="submit" :disabled="pending">{{ submitText }}</button>
      <button class="btn outline" type="button" :disabled="pending" @click="emit('cancel')">
        Annuler
      </button>
    </div>
  </form>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  border: 1px solid var(--dash-line);
  background: var(--paper);
  color: var(--dash-ink);
}
.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
label {
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.optional {
  text-transform: none;
  color: var(--dash-muted);
}
input,
select {
  font-family: var(--font-sans);
  font-size: 16px;
  padding: 10px 12px;
  color: var(--navy-ink);
  background: #fff;
  border: 1px solid var(--prussian);
  border-radius: 0;
}
input[aria-invalid='true'],
select[aria-invalid='true'] {
  border-color: var(--status-bad);
}
input:disabled,
select:disabled {
  opacity: 0.6;
}
.note {
  font-size: 13px;
  color: var(--dash-muted);
}
.error {
  font-size: 13px;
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
.btn:disabled {
  opacity: 0.6;
  cursor: progress;
}
.btn:focus-visible {
  outline-color: var(--signal);
}
</style>
