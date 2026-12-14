<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{
  panelId: string
  /** Field label, used for the accessible name of the toggle. */
  name: string
  text?: string
  url?: string
  open?: boolean
}>()

const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const button = ref<HTMLButtonElement | null>(null)
// Defense in depth: the API only sends https links, but never trust a href blindly.
const safeUrl = computed(() => (props.url?.startsWith('https://') ? props.url : undefined))

function close() {
  if (!props.open) return
  emit('update:open', false)
  button.value?.focus()
}
</script>

<template>
  <div class="field-help" @keydown.esc="close">
    <div class="row">
      <slot />
      <button
        v-if="text"
        ref="button"
        class="toggle"
        type="button"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-controls="panelId"
        :aria-label="`Aide : ${name}`"
        @click="emit('update:open', !open)"
      >
        ?
      </button>
    </div>
    <div v-if="text && open" :id="panelId" class="panel">
      <p>{{ text }}</p>
      <a v-if="safeUrl" :href="safeUrl" target="_blank" rel="noopener noreferrer">
        Ouvrir la page
      </a>
    </div>
  </div>
</template>

<style scoped>
.field-help {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.toggle {
  width: 20px;
  height: 20px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1;
  color: var(--prussian);
  background: transparent;
  border: 1px solid var(--prussian);
  border-radius: 0;
  cursor: pointer;
}
.toggle[aria-expanded='true'] {
  color: #fff;
  background: var(--prussian);
}
.toggle:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: 2px;
}
.panel {
  padding: 10px 12px;
  font-size: 13px;
  color: var(--dash-ink);
  background: var(--dash-panel);
  border: 1px solid var(--dash-line);
}
.panel p {
  margin: 0;
}
.panel a {
  display: inline-block;
  margin-top: 6px;
  color: var(--prussian);
  text-decoration: underline;
}
.panel a:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: 2px;
}
</style>
