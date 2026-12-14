<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { CheckStatus, ProjectPath } from '@switchyard/plugin-sdk'
import { formatClock, lastCheckedAt } from '~/utils/diagnostics'
import type { NodeDiagnostic, ProjectOverviewData } from '~/utils/diagnostics'

const props = defineProps<{
  project: ProjectOverviewData
  statuses: Partial<Record<string, CheckStatus>>
  diagnostics?: Record<string, NodeDiagnostic>
  path: ProjectPath
}>()

const incidentCount = computed(() => (props.project.incident ? 1 : 0))
const isEmpty = computed(() => props.path.nodes.length === 0)
const incidentLabel = computed(
  () => `${incidentCount.value} ${incidentCount.value > 1 ? 'incidents' : 'incident'} en cours`,
)

const checkedAt = computed(() => lastCheckedAt(props.diagnostics ?? {}))

// "il y a N min" depends on the current time: computed on the client after mount only, so the
// server-rendered HTML and the hydration pass agree (the relative part is simply omitted there).
const now = ref<number | null>(null)
onMounted(() => {
  now.value = Date.now()
})
const relative = computed(() => {
  if (now.value === null || !checkedAt.value) return null
  const minutes = Math.max(0, Math.floor((now.value - Date.parse(checkedAt.value)) / 60_000))
  if (Number.isNaN(minutes)) return null
  if (minutes < 60) return `il y a ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `il y a ${hours} h`
  return `il y a ${Math.floor(hours / 24)} j`
})
</script>

<template>
  <section class="head m-intro" :style="{ '--d': 0 }" aria-labelledby="project-title">
    <img
      class="bg"
      src="/img/dash-band.webp"
      alt=""
      aria-hidden="true"
      width="2400"
      height="520"
      decoding="async"
    />
    <div class="shade" aria-hidden="true"></div>
    <div class="ht-screen" aria-hidden="true"></div>
    <div class="info">
      <p class="mono-label kicker">Poste de contrôle · Projet</p>
      <h1 id="project-title">{{ project.name }}</h1>
      <div class="board">
        <span v-if="isEmpty" class="cell pill empty">
          <span class="lamp unknown" aria-hidden="true"></span>Aucun outil connecté
        </span>
        <span v-else-if="project.incident" class="cell pill bad">
          <span class="lamp" aria-hidden="true"></span>{{ incidentLabel }}
        </span>
        <span v-else class="cell pill ok">
          <span class="lamp" aria-hidden="true"></span>Tout circule · aucun incident
        </span>
        <span v-if="isEmpty" class="cell when">Projet créé aujourd'hui</span>
        <span v-else-if="checkedAt" class="cell when">
          Dernière vérification à {{ formatClock(checkedAt)
          }}<template v-if="relative"> · {{ relative }}</template>
        </span>
      </div>
    </div>
    <div v-if="!isEmpty" class="actions">
      <button
        type="button"
        class="btn outline"
        disabled
        aria-disabled="true"
        aria-describedby="recheck-note"
        title="Bientôt : vérification à la demande"
      >
        <PixelIcon name="refresh" />Revérifier
      </button>
      <span id="recheck-note" class="sr-only">Bientôt : vérification à la demande</span>
      <a href="#connections" class="btn signal"><PixelIcon name="plus" />Ajouter un outil</a>
    </div>
  </section>
</template>

<style scoped>
.head {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding: 56px 32px 32px;
  overflow: hidden;
  background-color: var(--prussian);
  color: var(--paper);
}
.bg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: right center;
}
.shade {
  position: absolute;
  inset: 0;
  background: rgba(27, 58, 140, 0.3);
}
.ht-screen {
  --ht-fade: 70%;
}
.info,
.actions {
  position: relative;
}
.info {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.kicker {
  color: var(--paper);
  opacity: 0.8;
}
h1 {
  font-size: clamp(40px, 5vw, 64px);
  line-height: 1;
  color: var(--paper);
  overflow-wrap: anywhere;
}
.board {
  display: flex;
  flex-wrap: wrap;
  align-self: flex-start;
  margin-top: 6px;
  border-top: 1px solid var(--line-light);
  border-left: 1px solid var(--line-light);
}
.cell {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-right: 1px solid var(--line-light);
  border-bottom: 1px solid var(--line-light);
  background: rgba(11, 22, 64, 0.55);
  color: var(--paper);
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.lamp {
  flex: none;
  width: 8px;
  height: 8px;
  background: var(--status-ok);
}
.pill.bad .lamp {
  background: var(--status-bad);
}
.lamp.unknown {
  background: var(--status-unknown);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 18px;
  border: 1px solid var(--line-light);
  border-radius: 0;
  background: rgba(11, 22, 64, 0.55);
  color: var(--paper);
  font-family: var(--font-mono);
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
}
.btn.outline:disabled {
  cursor: not-allowed;
}
.btn.signal {
  border-color: var(--signal);
  background: var(--signal);
  color: #fff;
  font-weight: 600;
}
.btn.signal:hover {
  border-color: #c0481a;
  background: #c0481a;
}
.btn:focus-visible {
  outline-color: var(--paper);
}
@media (max-width: 820px) {
  .head {
    padding: 40px 20px 24px;
  }
}
</style>
