<script setup lang="ts">
import { computed, reactive, ref, useId } from 'vue'
import FieldHelp from '~/components/dashboard/FieldHelp.vue'
import SectionHead from '~/components/dashboard/SectionHead.vue'
import { ApiError, issuesByField, useApi } from '~/composables/useApi'
import type {
  AlertChannelKind,
  ApiAlertChannel,
  ApiAlertChannelList,
  CreateAlertChannelBody,
} from '~/utils/api-types'

const LABEL_MAX = 100
const WEBHOOK_PREFIXES = [
  'https://discord.com/api/webhooks/',
  'https://discordapp.com/api/webhooks/',
]
const WEBHOOK_HELP =
  "Discord → paramètres du salon (roue dentée) → Intégrations → Webhooks → Nouveau webhook → Copier l'URL du webhook. Garde-la secrète : elle permet d'écrire dans ton salon."
const GENERIC = 'Une erreur est survenue.'

const props = defineProps<{
  projectId: string
  /** Null while unavailable (see `error`). */
  data: ApiAlertChannelList | null
  /** Message shown when the list could not be loaded. */
  error?: string
}>()

const emit = defineEmits<{ changed: [] }>()

const api = useApi()
const uid = useId()
const id = (key: string) => `${uid}-${key}`

const channels = computed(() => props.data?.channels ?? [])
const emailAvailable = computed(() => props.data?.emailAvailable ?? false)
const accountEmail = computed(() => props.data?.accountEmail ?? '')
const emailVerified = computed(() => props.data?.emailVerified ?? false)
const emailUsable = computed(() => emailAvailable.value && emailVerified.value)
const EMAIL_UNVERIFIED = 'Confirme ton adresse email pour recevoir des alertes par email.'

const creating = ref(false)
const pending = ref(false)
const confirmingId = ref<string | null>(null)
const fieldErrors = ref<Record<string, string>>({})
const formError = ref('')
const listError = ref('')
const helpOpen = ref(false)
const testResults = reactive<Record<string, { ok: boolean; message: string }>>({})

const kind = ref<AlertChannelKind>('discord')
const label = ref('')
const webhookUrl = ref('')

const errorOf = (key: string) => fieldErrors.value[key]
const describedBy = (key: string) => (errorOf(key) ? `${id(key)}-error` : undefined)

function resetErrors() {
  fieldErrors.value = {}
  formError.value = ''
  listError.value = ''
}

function openForm() {
  resetErrors()
  confirmingId.value = null
  kind.value = 'discord'
  label.value = ''
  webhookUrl.value = ''
  helpOpen.value = false
  creating.value = true
}

function closeForm() {
  creating.value = false
  webhookUrl.value = ''
  resetErrors()
}

function messageOf(err: unknown) {
  return err instanceof ApiError ? err.message : GENERIC
}

async function onSubmit() {
  if (pending.value) return
  resetErrors()
  const trimmed = label.value.trim()
  const errors: Record<string, string> = {}
  if (!trimmed) errors.label = 'Champ requis.'
  else if (trimmed.length > LABEL_MAX) errors.label = `${LABEL_MAX} caractères maximum.`

  let body: CreateAlertChannelBody
  if (kind.value === 'discord') {
    const url = webhookUrl.value.trim()
    if (!url) errors.webhookUrl = 'Champ requis.'
    else if (!WEBHOOK_PREFIXES.some((p) => url.startsWith(p)))
      errors.webhookUrl = "Cette URL n'est pas un webhook Discord."
    body = { kind: 'discord', label: trimmed, webhookUrl: url }
  } else {
    if (!emailAvailable.value) errors.kind = "L'envoi d'emails n'est pas configuré sur ce serveur."
    else if (!emailVerified.value) errors.kind = EMAIL_UNVERIFIED
    body = { kind: 'email', label: trimmed }
  }
  if (Object.keys(errors).length > 0) {
    fieldErrors.value = errors
    return
  }

  pending.value = true
  try {
    await api.createAlertChannel(props.projectId, body)
    creating.value = false
    webhookUrl.value = ''
    label.value = ''
    emit('changed')
  } catch (err) {
    if (err instanceof ApiError) {
      const issues = issuesByField(err.issues)
      fieldErrors.value = { ...issues }
      // Issues already explain the problem on the field; show the form error otherwise.
      formError.value = Object.keys(issues).length > 0 ? '' : err.message
    } else {
      formError.value = GENERIC
    }
  } finally {
    pending.value = false
  }
}

async function onToggle(channel: ApiAlertChannel) {
  if (pending.value) return
  resetErrors()
  pending.value = true
  try {
    await api.updateAlertChannel(props.projectId, channel.id, { enabled: !channel.enabled })
    emit('changed')
  } catch (err) {
    listError.value = messageOf(err)
  } finally {
    pending.value = false
  }
}

async function onTest(channel: ApiAlertChannel) {
  if (pending.value) return
  resetErrors()
  delete testResults[channel.id]
  pending.value = true
  try {
    await api.testAlertChannel(props.projectId, channel.id)
    testResults[channel.id] = { ok: true, message: 'Message de test envoyé.' }
  } catch (err) {
    testResults[channel.id] = { ok: false, message: messageOf(err) }
  } finally {
    pending.value = false
  }
}

async function onDelete(channel: ApiAlertChannel) {
  if (pending.value) return
  resetErrors()
  pending.value = true
  try {
    await api.deleteAlertChannel(props.projectId, channel.id)
    confirmingId.value = null
    delete testResults[channel.id]
    emit('changed')
  } catch (err) {
    listError.value = messageOf(err)
  } finally {
    pending.value = false
  }
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('fr-FR')
}

function lastDelivery(channel: ApiAlertChannel): string {
  if (!channel.lastDeliveryAt) return 'Aucun envoi pour l’instant'
  const when = formatDate(channel.lastDeliveryAt)
  return channel.lastDeliveryOk === false
    ? `Dernier envoi : échec · ${when}`
    : `Dernier envoi : réussi · ${when}`
}
</script>

<template>
  <section class="panel" aria-labelledby="alerts-title">
    <SectionHead title-id="alerts-title" index="03" label="Alertes" title="Tes alertes">
      Reçois un message quand une connexion passe en avertissement ou en erreur, et quand elle
      revient au vert.
      <template #actions>
        <button
          type="button"
          class="btn signal"
          data-test="add"
          :disabled="pending || !data || creating"
          @click="openForm"
        >
          <PixelIcon name="plus" />Ajouter une alerte
        </button>
      </template>
    </SectionHead>

    <p v-if="error" class="error" role="alert" data-test="load-error">{{ error }}</p>

    <form v-if="creating" class="form" novalidate data-test="form" @submit.prevent="onSubmit">
      <div class="field">
        <label :for="id('kind')">Type</label>
        <select
          :id="id('kind')"
          v-model="kind"
          name="kind"
          :disabled="pending"
          :aria-describedby="describedBy('kind')"
        >
          <option value="discord">Discord</option>
          <option value="email" :disabled="!emailUsable">Email</option>
        </select>
        <p v-if="!emailAvailable" class="note" data-test="email-unavailable">
          L'envoi d'emails n'est pas configuré sur ce serveur.
        </p>
        <p v-else-if="!emailVerified" class="note" data-test="email-unverified">
          {{ EMAIL_UNVERIFIED }}
        </p>
        <p v-if="errorOf('kind')" :id="`${id('kind')}-error`" class="error-text">
          {{ errorOf('kind') }}
        </p>
      </div>

      <div class="field">
        <label :for="id('label')">Nom</label>
        <input
          :id="id('label')"
          v-model="label"
          type="text"
          name="label"
          autocomplete="off"
          :maxlength="LABEL_MAX"
          :disabled="pending"
          :aria-invalid="errorOf('label') ? 'true' : undefined"
          :aria-describedby="describedBy('label')"
        />
        <p v-if="errorOf('label')" :id="`${id('label')}-error`" class="error-text">
          {{ errorOf('label') }}
        </p>
      </div>

      <div v-if="kind === 'discord'" class="field">
        <FieldHelp
          v-model:open="helpOpen"
          :panel-id="`${id('webhookUrl')}-help`"
          name="URL du webhook Discord"
          :text="WEBHOOK_HELP"
        >
          <label :for="id('webhookUrl')">URL du webhook Discord</label>
        </FieldHelp>
        <input
          :id="id('webhookUrl')"
          v-model="webhookUrl"
          type="password"
          name="webhookUrl"
          autocomplete="off"
          :spellcheck="false"
          :disabled="pending"
          :aria-invalid="errorOf('webhookUrl') ? 'true' : undefined"
          :aria-describedby="describedBy('webhookUrl')"
        />
        <p v-if="errorOf('webhookUrl')" :id="`${id('webhookUrl')}-error`" class="error-text">
          {{ errorOf('webhookUrl') }}
        </p>
      </div>
      <p v-else-if="emailUsable" class="note" data-test="email-note">
        Les alertes seront envoyées à {{ accountEmail }}.
      </p>

      <p v-if="formError" class="error-text" role="alert" data-test="form-error">
        {{ formError }}
      </p>

      <div class="actions">
        <button class="btn signal" type="submit" data-test="submit" :disabled="pending">
          {{ pending ? 'Veuillez patienter…' : 'Ajouter' }}
        </button>
        <button
          class="btn outline"
          type="button"
          data-test="cancel"
          :disabled="pending"
          @click="closeForm"
        >
          Annuler
        </button>
      </div>
    </form>

    <p v-if="listError" class="error" role="alert" data-test="list-error">{{ listError }}</p>

    <p v-if="data && channels.length === 0 && !creating" class="hint">
      Aucune alerte pour ce projet.
    </p>

    <ul v-if="channels.length" class="list">
      <li v-for="c in channels" :key="c.id" class="item" :data-test="`channel-${c.id}`">
        <div class="row">
          <div class="id">
            <h3>{{ c.label }}</h3>
            <p class="kind mono-label" data-test="kind">
              {{ c.kind === 'discord' ? 'DISCORD' : 'EMAIL' }}
            </p>
          </div>
          <button
            type="button"
            class="toggle"
            data-test="toggle"
            :aria-pressed="c.enabled ? 'true' : 'false'"
            :disabled="pending"
            @click="onToggle(c)"
          >
            {{ c.enabled ? 'Activée' : 'Désactivée' }}
          </button>
        </div>

        <dl class="values">
          <dt>Destination</dt>
          <dd data-test="destination">{{ c.destination }}</dd>
          <dt>Envoi</dt>
          <dd data-test="delivery">{{ lastDelivery(c) }}</dd>
        </dl>

        <p
          v-if="testResults[c.id]"
          :class="testResults[c.id]!.ok ? 'note' : 'error-text'"
          :role="testResults[c.id]!.ok ? 'status' : 'alert'"
          data-test="test-result"
        >
          {{ testResults[c.id]!.message }}
        </p>

        <div v-if="confirmingId === c.id" class="confirm" role="group">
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
            data-test="test"
            :disabled="pending"
            @click="onTest(c)"
          >
            Tester
          </button>
          <button
            type="button"
            class="btn outline"
            data-test="delete"
            :disabled="pending"
            @click="((confirmingId = c.id), closeForm())"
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
.hint,
.note {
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
.error-text {
  font-size: 13px;
  font-weight: 500;
  color: var(--status-bad-text);
}
.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  border: 1px solid var(--dash-line);
  background: var(--paper);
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
input[aria-invalid='true'] {
  border-color: var(--status-bad);
}
input:disabled,
select:disabled {
  opacity: 0.6;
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
.kind {
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--dash-muted);
}
.toggle {
  flex: none;
  padding: 8px 12px;
  border: 1px solid var(--prussian);
  border-radius: 0;
  background: transparent;
  color: var(--prussian);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  cursor: pointer;
}
.toggle[aria-pressed='true'] {
  background: var(--prussian);
  color: #fff;
}
.toggle:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.toggle:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: 2px;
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
.item .btn {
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
