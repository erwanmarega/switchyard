<script setup lang="ts">
import { ref } from 'vue'
import { ApiError, issuesByField, useApi } from '~/composables/useApi'
import type { ApiProject } from '~/utils/api-types'
import { NAME_TAKEN_MESSAGE, projectNameError } from '~/utils/project-name'

const emit = defineEmits<{ created: [project: ApiProject] }>()

const api = useApi()
const name = ref('')
const error = ref('')
const pending = ref(false)

async function onSubmit() {
  if (pending.value) return
  const invalid = projectNameError(name.value)
  if (invalid) {
    error.value = invalid
    return
  }
  error.value = ''
  pending.value = true
  try {
    const project = await api.createProject(name.value.trim())
    name.value = ''
    emit('created', project)
  } catch (err) {
    if (err instanceof ApiError) {
      error.value =
        err.status === 409 ? NAME_TAKEN_MESSAGE : (issuesByField(err.issues).name ?? err.message)
    } else {
      error.value = 'Une erreur est survenue.'
    }
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <form class="create" novalidate @submit.prevent="onSubmit">
    <label for="project-name">Nom du projet</label>
    <div class="row">
      <input
        id="project-name"
        v-model="name"
        type="text"
        autocomplete="off"
        placeholder="mon-saas"
        :aria-invalid="error ? 'true' : undefined"
        :aria-describedby="error ? 'project-name-error' : undefined"
      />
      <button type="submit" :disabled="pending">
        <PixelIcon name="plus" />{{ pending ? 'Création…' : 'Créer le projet' }}
      </button>
    </div>
    <p v-if="error" id="project-name-error" class="error" role="alert">{{ error }}</p>
  </form>
</template>

<style scoped>
.create {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: 520px;
  text-align: left;
}
label {
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--dash-muted);
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
input {
  flex: 1 1 220px;
  min-height: 44px;
  padding: 0 14px;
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
button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 20px;
  border: 1px solid var(--signal);
  border-radius: 0;
  background: var(--signal);
  color: #fff;
  font-family: var(--font-mono);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
button:hover {
  border-color: #c0481a;
  background: #c0481a;
}
button:disabled {
  opacity: 0.6;
  cursor: progress;
}
.error {
  margin: 0;
  font-size: 14px;
  color: var(--status-bad-text);
}
</style>
