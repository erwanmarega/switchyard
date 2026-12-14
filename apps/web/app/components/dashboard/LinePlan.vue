<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { CheckStatus, ProjectPath } from '@switchyard/plugin-sdk'
import type { NodeDiagnostic, ProjectIncident } from '~/utils/diagnostics'
import { computeLinePlan } from '~/three/line-plan-layout'
import { STATUS_LABELS } from '~/utils/to-flow'
import { isWebGLAvailable } from '~/utils/webgl'
import {
  estimateStationSize,
  estimateTagSize,
  labelRect,
  LABEL_OFFSET,
  placeStationLabels,
  puckRect,
  rectFromAnchor,
  resolveLabelCollisions,
} from '~/utils/plan-labels'
// Type-only import: three.js itself is loaded lazily, see start().
import type { LinePlanController, LinePlanView } from '~/three/line-plan'

const props = defineProps<{
  path: ProjectPath
  statuses: Partial<Record<string, CheckStatus>>
  diagnostics?: Record<string, NodeDiagnostic>
  incident: ProjectIncident | null
  selectedId: string | null
}>()
const emit = defineEmits<{ select: [id: string]; unsupported: [] }>()

interface Spot {
  x: number
  y: number
}
interface Tag {
  key: string
  text: string
  x: number
  y: number
  transform: string
  kind: 'symptom' | 'cause' | 'cut'
  /** Direction to move in when the tag collides: -1 up, 1 down. */
  dir: -1 | 1
  /** Original anchor, kept for the leader line of a moved tag. */
  ox: number
  oy: number
  moved: boolean
}
type RawTag = Omit<Tag, 'ox' | 'oy' | 'moved'>

const VIEW_NAMES: Record<LinePlanView, string> = { persp: 'Perspective', plan: 'Plan' }

const wrap = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const canvasKey = ref(0)
const phase = ref<'loading' | 'ready'>('loading')
const view = ref<LinePlanView>('persp')
const spots = ref<Record<string, Spot>>({})
const sides = ref<Record<string, boolean>>({})
const isAbove = (id: string, z: number) => sides.value[id] ?? z < 0
const tags = ref<Tag[]>([])

const controller = shallowRef<LinePlanController | null>(null)
let stopChange: (() => void) | null = null
let resizeObserver: ResizeObserver | null = null
let generation = 0

const layout = computed(() => computeLinePlan(props.path, props.statuses, props.incident))

const stationCount = computed(() => layout.value.stations.length)
const trackCount = computed(() => layout.value.tracks.filter((t) => t.edgeId).length)
const countLabel = computed(() => {
  const g = stationCount.value
  const v = trackCount.value
  return `${g} ${g > 1 ? 'gares' : 'gare'} · ${v} ${v > 1 ? 'voies' : 'voie'}`
})

const statusOf = (id: string): CheckStatus => props.statuses[id] ?? 'unknown'
const lineOf = (id: string) => props.diagnostics?.[id]?.statusLine ?? STATUS_LABELS[statusOf(id)]

const ariaLabel = computed(() => {
  const stations = layout.value.stations
  const main = stations.filter((s) => s.onMain).map((s) => s.label)
  const branches = stations.filter((s) => !s.onMain).map((s) => s.label)
  const parts = [`Plan de ligne : ${main.join(', ')} sur la ligne principale`]
  if (branches.length) parts[0] += ` ; ${branches.join(' et ')} en embranchement`
  parts[0] += '.'
  const incident = props.incident
  if (incident) {
    const labelOf = (id: string) => props.path.nodes.find((n) => n.id === id)?.label ?? id
    const broken = props.path.edges.filter((e) => incident.brokenEdgeIds.includes(e.id))
    for (const e of broken) parts.push(`Voie ${labelOf(e.from)} vers ${labelOf(e.to)} coupée.`)
    // The cause may match no station (connection not placed on the path): nothing to name then.
    if (props.path.nodes.some((n) => n.id === incident.causeNodeId)) {
      parts.push(
        `Cause probable : ${labelOf(incident.causeNodeId)}, ${incident.causeTag.toLowerCase()}.`,
      )
    }
  } else if (stations.every((s) => s.status === 'ok')) {
    parts.push('Toutes les gares sont opérationnelles.')
  }
  parts.push(`États : ${stations.map((s) => `${s.label} ${STATUS_LABELS[s.status]}`).join(', ')}.`)
  return parts.join(' ')
})

/** Re-projects every label and tag from the current camera. */
function refresh() {
  const ctrl = controller.value
  if (!ctrl) return
  const next: Record<string, Spot> = {}
  for (const s of layout.value.stations) next[s.id] = ctrl.project(s.x, s.z)
  spots.value = next
  const sizes = new Map(
    layout.value.stations.map((st) => [st.id, estimateStationSize(st.label, lineOf(st.id))]),
  )
  sides.value = placeStationLabels(
    layout.value.stations.map((st) => ({
      id: st.id,
      point: next[st.id]!,
      size: sizes.get(st.id)!,
      above: st.z < 0,
    })),
  )

  const incident = props.incident
  const out: RawTag[] = []
  const symptom = incident && layout.value.stations.find((s) => s.id === incident.symptomNodeId)
  const cause = incident && layout.value.stations.find((s) => s.id === incident.causeNodeId)
  if (incident && symptom) {
    const p = next[symptom.id]!
    // A station on the upper row carries its label above it: the tag then goes to its left.
    out.push(
      symptom.z < 0
        ? {
            key: 'symptom',
            kind: 'symptom',
            text: 'SYMPTÔME',
            x: p.x - 30,
            y: p.y,
            transform: 'translate(-100%, -50%)',
            dir: -1,
          }
        : {
            key: 'symptom',
            kind: 'symptom',
            text: 'SYMPTÔME',
            x: p.x,
            y: p.y - 30,
            transform: 'translate(-50%, -100%)',
            dir: -1,
          },
    )
  }
  if (incident && cause) {
    const p = next[cause.id]!
    out.push({
      key: 'cause',
      kind: 'cause',
      text: `CAUSE PROBABLE · ${incident.causeTag}`,
      // Centred above the cause: beside it, the tag covered the next station on the line.
      x: p.x,
      y: p.y - 34,
      transform: 'translate(-50%, -100%)',
      dir: -1,
    })
  }
  const cut = incident && layout.value.tracks.find((t) => t.broken)
  if (cut && cut.points.length >= 2) {
    const a = cut.points[cut.points.length - 2]!
    const b = cut.points[cut.points.length - 1]!
    const p = ctrl.project((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
    out.push({
      key: 'cut',
      kind: 'cut',
      text: 'VOIE COUPÉE',
      x: p.x - 16,
      y: p.y,
      transform: 'translate(-100%, -50%)',
      dir: 1,
    })
  }

  // Keep the tags clear of each other and of the station labels.
  const obstacles = layout.value.stations.flatMap((st) => [
    labelRect(next[st.id]!, sizes.get(st.id)!, isAbove(st.id, st.z)),
    puckRect(next[st.id]!),
  ])
  const rects = out.map((t) => rectFromAnchor(t.x, t.y, estimateTagSize(t.text), t.transform))
  const shifts = resolveLabelCollisions(
    out.map((t, i) => ({ rect: rects[i]!, dir: t.dir })),
    obstacles,
    { width: wrap.value?.clientWidth ?? 0, height: wrap.value?.clientHeight ?? 0 },
  )
  tags.value = out.map((t, i) => {
    const { dx, dy } = shifts[i]!
    return {
      ...t,
      x: t.x + dx,
      y: t.y + dy,
      ox: t.x,
      oy: t.y,
      moved: Math.hypot(dx, dy) > 8,
    }
  })
}

function teardown() {
  stopChange?.()
  stopChange = null
  controller.value?.dispose()
  controller.value = null
}

async function start() {
  const current = ++generation
  if (!isWebGLAvailable()) {
    emit('unsupported')
    return
  }
  try {
    // three.js stays out of the main bundle: this import is its own lazy chunk.
    const { createLinePlan } = await import('~/three/line-plan')
    if (current !== generation || !canvas.value) return
    const created = createLinePlan(canvas.value, {
      layout: layout.value,
      selectedId: props.selectedId,
      reducedMotion:
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      view: view.value,
      onPick: (id) => emit('select', id),
    })
    controller.value = created
    stopChange = created.onChange(refresh)
    const box = wrap.value
    if (box?.clientWidth && box.clientHeight) created.resize(box.clientWidth, box.clientHeight)
    refresh()
    phase.value = 'ready'
  } catch {
    // No WebGL, a failed chunk or a failed context: the page falls back to the 2D graph.
    if (current === generation) emit('unsupported')
  }
}

/** A fresh canvas per scene: a WebGL canvas cannot cleanly get a second renderer. */
async function rebuild() {
  generation++
  teardown()
  canvasKey.value++
  await nextTick()
  await start()
}

function setView(next: LinePlanView) {
  view.value = next
  controller.value?.setView(next)
}

onMounted(() => {
  if (wrap.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      const box = wrap.value
      if (box?.clientWidth && box.clientHeight) {
        controller.value?.resize(box.clientWidth, box.clientHeight)
      }
    })
    resizeObserver.observe(wrap.value)
  }
  void start()
})

onBeforeUnmount(() => {
  generation++
  resizeObserver?.disconnect()
  teardown()
})

watch(
  () => [props.path, props.statuses, props.incident],
  () => void rebuild(),
  { deep: true },
)
watch(
  () => props.selectedId,
  (id) => controller.value?.setSelected(id),
)
</script>

<template>
  <div ref="wrap" class="plan">
    <canvas
      :key="canvasKey"
      ref="canvas"
      class="canvas"
      role="img"
      :aria-label="ariaLabel"
    ></canvas>

    <span class="mark mark-tl" aria-hidden="true"></span>
    <span class="mark mark-tr" aria-hidden="true"></span>
    <span class="mark mark-bl" aria-hidden="true"></span>
    <span class="mark mark-br" aria-hidden="true"></span>

    <template v-if="phase === 'ready'">
      <svg class="leaders" aria-hidden="true">
        <template v-for="t in tags" :key="t.key">
          <line v-if="t.moved" :x1="t.ox" :y1="t.oy" :x2="t.x" :y2="t.y" class="leader" />
        </template>
      </svg>

      <button
        v-for="s in layout.stations"
        v-show="spots[s.id]"
        :key="s.id"
        type="button"
        class="station"
        :class="{ selected: selectedId === s.id, above: isAbove(s.id, s.z) }"
        :style="{
          left: `${spots[s.id]?.x ?? 0}px`,
          top: `${(spots[s.id]?.y ?? 0) + (isAbove(s.id, s.z) ? -LABEL_OFFSET : LABEL_OFFSET)}px`,
        }"
        :aria-pressed="selectedId === s.id ? 'true' : 'false'"
        :aria-label="`${s.label} — ${STATUS_LABELS[s.status]}, afficher le détail`"
        @click="emit('select', s.id)"
      >
        <span class="name">{{ s.label }}</span>
        <span class="line" :class="`line-${s.status}`">
          <span class="lamp" aria-hidden="true"></span>
          <span class="line-text">{{ lineOf(s.id) }}</span>
        </span>
      </button>

      <div
        v-for="t in tags"
        :key="t.key"
        class="tag"
        :class="`tag-${t.kind}`"
        :style="{ left: `${t.x}px`, top: `${t.y}px`, transform: t.transform }"
        aria-hidden="true"
      >
        {{ t.text }}
      </div>
    </template>

    <div v-if="phase === 'loading'" class="loading" role="status">
      <span class="loading-text"
        ><span class="loading-lamp" aria-hidden="true"></span>Chargement du plan…</span
      >
    </div>

    <div class="toggle" role="group" aria-label="Vue du plan">
      <button
        type="button"
        class="toggle-btn"
        :class="{ active: view === 'persp' }"
        :aria-pressed="view === 'persp' ? 'true' : 'false'"
        @click="setView('persp')"
      >
        Perspective
      </button>
      <button
        type="button"
        class="toggle-btn"
        :class="{ active: view === 'plan' }"
        :aria-pressed="view === 'plan' ? 'true' : 'false'"
        @click="setView('plan')"
      >
        Plan
      </button>
    </div>

    <span class="hint"
      ><span class="hint-glyph" aria-hidden="true">↔</span>Glisser pour pivoter</span
    >

    <div class="cartouche" aria-hidden="true">
      <div class="cell cell-title">
        <span class="cartouche-title">PLAN DE LIGNE</span>
        <span class="cartouche-view">{{ VIEW_NAMES[view] }}</span>
      </div>
      <div class="cell cell-count">{{ countLabel }}</div>
    </div>
  </div>
</template>

<style scoped>
.plan {
  position: relative;
  height: 460px;
  overflow: hidden;
  background: var(--paper);
  color: var(--dash-ink);
}
.canvas {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  cursor: grab;
  touch-action: pan-y;
}
.mark {
  position: absolute;
  z-index: 1;
  width: 12px;
  height: 12px;
  border: 0 solid rgba(27, 58, 140, 0.5);
  pointer-events: none;
}
.mark-tl {
  top: 6px;
  left: 6px;
  border-top-width: 1px;
  border-left-width: 1px;
}
.mark-tr {
  top: 6px;
  right: 6px;
  border-top-width: 1px;
  border-right-width: 1px;
}
.mark-bl {
  bottom: 6px;
  left: 6px;
  border-bottom-width: 1px;
  border-left-width: 1px;
}
.mark-br {
  right: 6px;
  bottom: 6px;
  border-right-width: 1px;
  border-bottom-width: 1px;
}
.leaders {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
.leader {
  stroke: var(--status-bad-text);
  stroke-width: 1;
  opacity: 0.7;
}
.station {
  position: absolute;
  transform: translateX(-50%);
}
.station.above {
  transform: translate(-50%, -100%);
}
.station {
  margin: 0;
  padding: 4px 8px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
  font: inherit;
  background: rgba(244, 241, 232, 0.96);
  border: 1px solid var(--dash-line);
  border-radius: 0;
}
.station:hover {
  border-color: rgba(27, 58, 140, 0.5);
}
.station.selected {
  border-color: var(--prussian);
  box-shadow: inset 2px 0 0 var(--prussian);
}
.station:focus-visible {
  outline: 2px solid var(--prussian);
  outline-offset: 2px;
}
.name {
  display: block;
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 600;
  color: var(--prussian);
}
.line {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 220px;
  margin-top: 2px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--dash-ink);
}
.line-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lamp {
  flex: none;
  width: 7px;
  height: 7px;
  background: var(--status-unknown);
}
.line-ok .lamp,
.lamp-ok {
  background: var(--status-ok);
}
.line-warning .lamp,
.lamp-warning {
  background: var(--status-warn);
}
.line-error .lamp,
.lamp-error {
  background: var(--status-bad);
}
.line-unknown .lamp,
.lamp-unknown {
  background: var(--status-unknown);
}
.line-warning {
  color: var(--status-warn-text);
}
.line-error {
  color: var(--status-bad-text);
}
.line-unknown {
  color: var(--dash-muted);
}
.tag {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  white-space: nowrap;
  pointer-events: none;
}
.tag-symptom {
  background: var(--paper);
  border-color: var(--status-bad-text);
  color: var(--status-bad-text);
}
.tag-cause {
  background: var(--navy-ink);
  border-color: var(--navy-ink);
  color: var(--paper);
}
.tag-cause::before {
  content: '';
  flex: none;
  width: 7px;
  height: 7px;
  background: var(--signal);
}
.tag-cut {
  background: var(--paper);
  border: 1px dashed var(--status-bad-text);
  color: var(--status-bad-text);
}
.loading {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--paper);
}
.loading-text {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--dash-muted);
}
.loading-lamp {
  width: 8px;
  height: 8px;
  background: var(--signal);
  animation: plan-blink 1s steps(2, start) infinite;
}
@keyframes plan-blink {
  50% {
    opacity: 0.2;
  }
}
@media (prefers-reduced-motion: reduce) {
  .loading-lamp {
    animation: none;
  }
}
.toggle {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 3;
  display: flex;
  border: 1px solid var(--prussian);
  background: var(--paper);
}
.toggle-btn {
  height: 32px;
  padding: 0 14px;
  border: none;
  border-radius: 0;
  background: var(--paper);
  color: var(--prussian);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.toggle-btn.active {
  background: var(--navy-ink);
  color: var(--paper);
}
.toggle-btn:focus-visible {
  outline: 2px solid var(--prussian);
  outline-offset: -2px;
}
.hint {
  position: absolute;
  left: 16px;
  bottom: 16px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--dash-line);
  background: rgba(244, 241, 232, 0.94);
  font-family: var(--font-mono);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--dash-muted);
  pointer-events: none;
}
.hint-glyph {
  color: var(--prussian);
}
.cartouche {
  position: absolute;
  right: 16px;
  bottom: 16px;
  z-index: 1;
  width: 240px;
  border: 1px solid var(--prussian);
  background: rgba(244, 241, 232, 0.94);
  font-family: var(--font-mono);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--dash-ink);
  pointer-events: none;
}
.cell {
  padding: 6px 10px;
}
.cell + .cell {
  border-top: 1px solid var(--prussian);
}
.cell-title {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.cartouche-title {
  font-family: var(--font-pixel);
  font-size: 16px;
  letter-spacing: 0;
  color: var(--prussian);
}
.cartouche-view {
  font-size: 10px;
  color: var(--dash-muted);
}
.cell-count {
  font-size: 10px;
  font-weight: 600;
}
@media (max-width: 820px) {
  .plan {
    height: 360px;
  }
}
</style>
