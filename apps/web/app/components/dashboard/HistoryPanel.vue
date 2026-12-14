<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import SectionHead from '~/components/dashboard/SectionHead.vue'
import { useApi } from '~/composables/useApi'
import type {
  ApiCheckHistory,
  ApiConnection,
  ApiIncident,
  ApiIntegration,
  HistoryRange,
} from '~/utils/api-types'
import { formatCheckedAt, formatClock } from '~/utils/diagnostics'
import { availability, formatAvailability, formatDuration, positionSegments } from '~/utils/history'
import { STATUS_LABELS, STATUS_VARS } from '~/utils/to-flow'

const INCIDENTS_PAGE = 20

const props = defineProps<{
  projectId: string
  connections: ApiConnection[]
  integrations: ApiIntegration[]
}>()

const api = useApi()

const ranges: { value: HistoryRange; label: string }[] = [
  { value: '24h', label: '24 h' },
  { value: '7d', label: '7 j' },
]
const range = ref<HistoryRange>('24h')

const history = ref<ApiCheckHistory | null>(null)
const historyLoading = ref(false)
const historyError = ref(false)

const incidents = ref<ApiIncident[]>([])
const nextBefore = ref<string | null>(null)
const incidentsLoading = ref(false)
const incidentsError = ref(false)
const loadingMore = ref(false)
const moreError = ref(false)

// Wall clock for "en cours depuis": set on the client only so server and client markup agree.
const now = ref<number | null>(null)

// A newer request supersedes an older one still in flight.
let historyToken = 0
async function loadHistory() {
  const token = ++historyToken
  historyLoading.value = true
  historyError.value = false
  try {
    const result = await api.checkHistory(props.projectId, range.value)
    if (token !== historyToken) return
    history.value = result
  } catch {
    if (token !== historyToken) return
    history.value = null
    historyError.value = true
  } finally {
    if (token === historyToken) historyLoading.value = false
  }
}

async function loadIncidents() {
  incidentsLoading.value = true
  incidentsError.value = false
  moreError.value = false
  try {
    const result = await api.listIncidents(props.projectId, {
      state: 'all',
      limit: INCIDENTS_PAGE,
    })
    incidents.value = result.incidents
    nextBefore.value = result.nextBefore
  } catch {
    incidents.value = []
    nextBefore.value = null
    incidentsError.value = true
  } finally {
    incidentsLoading.value = false
  }
}

async function loadMore() {
  if (!nextBefore.value || loadingMore.value) return
  loadingMore.value = true
  moreError.value = false
  try {
    const result = await api.listIncidents(props.projectId, {
      state: 'all',
      limit: INCIDENTS_PAGE,
      before: nextBefore.value,
    })
    incidents.value = [...incidents.value, ...result.incidents]
    nextBefore.value = result.nextBefore
  } catch {
    moreError.value = true
  } finally {
    loadingMore.value = false
  }
}

function setRange(next: HistoryRange) {
  if (next === range.value) return
  range.value = next
  void loadHistory()
}

function retry() {
  void loadHistory()
  void loadIncidents()
}

onMounted(() => {
  now.value = Date.now()
  void loadHistory()
  void loadIncidents()
})

const connectionOf = (id: string) => props.connections.find((c) => c.id === id)
const connectionLabel = (id: string) => connectionOf(id)?.label ?? 'Connexion supprimée'
const integrationOf = (connectionId: string) =>
  props.integrations.find((i) => i.id === connectionOf(connectionId)?.integrationId)

const when = (iso: string) => (range.value === '24h' ? formatClock(iso) : formatCheckedAt(iso))

interface BarView {
  key: string
  title: string
  availability: string
  summary: string
  segments: {
    key: string
    left: number
    width: number
    color: string
    title: string
  }[]
}
interface ConnectionView {
  id: string
  label: string
  integration: string
  bars: BarView[]
}

const connectionViews = computed<ConnectionView[]>(() => {
  const h = history.value
  if (!h) return []
  const views: ConnectionView[] = []
  for (const connection of props.connections) {
    const bars: BarView[] = []
    for (const series of h.series.filter((s) => s.connectionId === connection.id)) {
      const checkTitle =
        integrationOf(connection.id)?.checks.find((c) => c.id === series.checkId)?.title ??
        series.checkId
      const percent = formatAvailability(availability(series.segments, h.from, h.to))
      const problems = series.segments.filter(
        (s) => s.status === 'warning' || s.status === 'error',
      ).length
      bars.push({
        key: series.checkId,
        title: checkTitle,
        availability: percent,
        summary:
          percent === '—'
            ? `${checkTitle} : aucune donnée sur la période.`
            : `${checkTitle} : disponibilité ${percent}, ${problems} période(s) en avertissement ou en erreur.`,
        segments: positionSegments(series.segments, h.from, h.to).map((p, i) => ({
          key: `${i}-${p.segment.from}`,
          left: p.left,
          width: p.width,
          color: STATUS_VARS[p.segment.status],
          title: `${STATUS_LABELS[p.segment.status]} · ${when(p.segment.from)}–${when(p.segment.to)} · ${p.segment.message}`,
        })),
      })
    }
    if (bars.length) {
      views.push({
        id: connection.id,
        label: connection.label,
        integration: integrationOf(connection.id)?.name ?? connection.integrationId,
        bars,
      })
    }
  }
  return views
})

function durationLabel(incident: ApiIncident): string {
  const opened = Date.parse(incident.openedAt)
  if (incident.resolvedAt === null) {
    return now.value === null ? 'en cours' : `en cours depuis ${formatDuration(now.value - opened)}`
  }
  return formatDuration(Date.parse(incident.resolvedAt) - opened)
}
</script>

<template>
  <section class="panel" aria-labelledby="history-title">
    <SectionHead title-id="history-title" index="04" label="Historique" title="Ce qui s'est passé">
      Disponibilité de chaque vérification et incidents passés.
      <template #actions>
        <span class="toggle" role="group" aria-label="Période">
          <button
            v-for="r in ranges"
            :key="r.value"
            type="button"
            :data-test="`range-${r.value}`"
            :aria-pressed="range === r.value"
            @click="setRange(r.value)"
          >
            {{ r.label }}
          </button>
        </span>
      </template>
    </SectionHead>

    <div v-if="historyError || incidentsError" class="error" role="alert" data-test="error">
      <p>Impossible de charger l'historique.</p>
      <button type="button" class="btn outline" data-test="retry" @click="retry">Réessayer</button>
    </div>

    <p v-if="historyLoading && !history" class="note mono-label" role="status" data-test="loading">
      Chargement…
    </p>

    <template v-if="history">
      <p v-if="connectionViews.length === 0" class="hint" data-test="no-series">
        Aucune vérification sur la période.
      </p>
      <ul v-else class="connections" :aria-busy="historyLoading">
        <li v-for="c in connectionViews" :key="c.id" class="connection" data-test="connection">
          <h3>
            {{ c.label }} <span class="integration">({{ c.integration }})</span>
          </h3>
          <ul class="bars">
            <li v-for="b in c.bars" :key="b.key" class="bar-row" data-test="bar-row">
              <span class="check-title">{{ b.title }}</span>
              <div class="bar" aria-hidden="true" data-test="bar">
                <span
                  v-for="s in b.segments"
                  :key="s.key"
                  class="seg"
                  data-test="segment"
                  :title="s.title"
                  :style="{ left: `${s.left}%`, width: `${s.width}%`, background: s.color }"
                ></span>
              </div>
              <span class="pct" aria-hidden="true" data-test="availability">{{
                b.availability
              }}</span>
              <span class="sr-only" data-test="summary">{{ b.summary }}</span>
            </li>
          </ul>
        </li>
      </ul>
      <p class="legend mono-label" aria-hidden="true">
        <span><i class="chip" :style="{ background: STATUS_VARS.ok }"></i>OK</span>
        <span><i class="chip" :style="{ background: STATUS_VARS.warning }"></i>Attention</span>
        <span><i class="chip" :style="{ background: STATUS_VARS.error }"></i>Bloqué</span>
        <span><i class="chip" :style="{ background: STATUS_VARS.unknown }"></i>Inconnu</span>
        <span><i class="chip nodata"></i>Pas de données</span>
      </p>
    </template>

    <section class="incidents" aria-labelledby="incidents-title">
      <h3 id="incidents-title" class="mono-label kicker">Incidents</h3>
      <p v-if="incidentsLoading" class="note mono-label" role="status">Chargement…</p>
      <template v-else-if="!incidentsError">
        <p v-if="incidents.length === 0" class="hint" data-test="no-incidents">
          Aucun incident sur la période.
        </p>
        <ul v-else class="list">
          <li v-for="i in incidents" :key="i.id" class="item" data-test="incident">
            <span class="sev" :class="i.severity" data-test="severity">{{
              i.severity === 'error' ? 'Erreur' : 'Avertissement'
            }}</span>
            <div class="what">
              <p class="who">{{ connectionLabel(i.connectionId) }}</p>
              <p class="summary">{{ i.summary }}</p>
            </div>
            <dl class="times">
              <dt class="sr-only">Ouverture</dt>
              <dd data-test="opened">ouvert le {{ formatCheckedAt(i.openedAt) }}</dd>
              <dt class="sr-only">Résolution</dt>
              <dd data-test="resolved">
                {{ i.resolvedAt ? `résolu le ${formatCheckedAt(i.resolvedAt)}` : 'en cours' }}
              </dd>
              <dt class="sr-only">Durée</dt>
              <dd data-test="duration">{{ durationLabel(i) }}</dd>
            </dl>
          </li>
        </ul>
        <p v-if="moreError" class="error-text" role="alert" data-test="more-error">
          Impossible de charger la suite.
        </p>
        <button
          v-if="nextBefore"
          type="button"
          class="btn outline more"
          data-test="more"
          :disabled="loadingMore"
          @click="loadMore"
        >
          {{ loadingMore ? 'Chargement…' : 'Voir plus' }}
        </button>
      </template>
    </section>
  </section>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  gap: 24px;
  color: var(--dash-ink);
}
.panel > :deep(.section-head) {
  margin-bottom: 0;
}
.toggle {
  display: inline-flex;
}
.toggle button {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--prussian);
  border-radius: 0;
  background: transparent;
  color: var(--prussian);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  cursor: pointer;
}
.toggle button + button {
  margin-left: -1px;
}
.toggle button[aria-pressed='true'] {
  background: var(--prussian);
  color: #fff;
}
.toggle button:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: 2px;
}
.note,
.hint {
  font-size: 13px;
  color: var(--dash-muted);
}
.error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-left: 2px solid var(--status-bad);
  font-size: 14px;
  font-weight: 500;
  color: var(--status-bad-text);
}
.error p {
  margin: 0;
}
.error-text {
  font-size: 13px;
  font-weight: 500;
  color: var(--status-bad-text);
}
.btn {
  align-self: flex-start;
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
.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.btn:focus-visible {
  outline: 2px solid var(--signal);
  outline-offset: 2px;
}
ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.connections {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.connection {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px;
  border: 1px solid var(--dash-line);
  background: var(--paper);
}
h3 {
  font-size: 22px;
  color: var(--prussian);
  overflow-wrap: anywhere;
}
.integration {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--dash-muted);
}
.bars {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.bar-row {
  display: grid;
  grid-template-columns: minmax(120px, 200px) minmax(0, 1fr) 64px;
  align-items: center;
  gap: 12px;
}
.check-title {
  font-size: 13px;
  overflow-wrap: anywhere;
}
.bar {
  position: relative;
  height: 18px;
  border: 1px solid var(--dash-line);
  background: repeating-linear-gradient(135deg, var(--dash-panel) 0 4px, var(--paper) 4px 8px);
}
.seg {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 1px;
}
.pct {
  font-family: var(--font-mono);
  font-size: 12px;
  text-align: right;
  white-space: nowrap;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin: 0;
  color: var(--dash-muted);
}
.legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.chip {
  width: 12px;
  height: 12px;
}
.chip.nodata {
  border: 1px solid var(--dash-line);
  background: repeating-linear-gradient(135deg, var(--dash-panel) 0 3px, var(--paper) 3px 6px);
}
.incidents {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.kicker {
  color: var(--prussian);
  opacity: 0.8;
}
.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: 16px;
  padding: 16px 20px;
  border: 1px solid var(--dash-line);
  background: var(--paper);
}
.sev {
  padding: 2px 8px;
  color: #fff;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.sev.error {
  background: var(--status-bad);
}
.sev.warning {
  background: var(--status-warn-text);
}
.who {
  margin: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.summary {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--dash-muted);
  overflow-wrap: anywhere;
}
.times {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--dash-muted);
  text-align: right;
}
.times dd {
  margin: 0;
}
@media (max-width: 700px) {
  .bar-row {
    grid-template-columns: minmax(0, 1fr) 64px;
  }
  .check-title {
    grid-column: 1 / -1;
  }
  .item {
    grid-template-columns: 1fr;
  }
  .times {
    text-align: left;
  }
}
</style>
