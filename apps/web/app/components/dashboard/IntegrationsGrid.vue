<script setup lang="ts">
import SectionHead from '~/components/dashboard/SectionHead.vue'
import type { ApiIntegration } from '~/utils/api-types'

/** @deprecated Use `ApiIntegration` from `~/utils/api-types`. */
export type IntegrationSummary = ApiIntegration

defineProps<{
  integrations: ApiIntegration[] | undefined
  loading: boolean
  failed: boolean
}>()
</script>

<template>
  <section aria-labelledby="integrations-title">
    <SectionHead
      title-id="integrations-title"
      index="05"
      label="Intégrations"
      title="Intégrations disponibles"
    />

    <p v-if="loading" class="note mono-label">Chargement…</p>
    <p v-else-if="failed" class="error-box">
      Impossible de récupérer les intégrations. Vérifiez que l'API est démarrée et que votre session
      est active.
    </p>
    <ul v-else-if="integrations?.length" class="grid">
      <li v-for="i in integrations" :key="i.id" class="cell">
        <span class="slug mono-label">{{ i.id }}</span>
        <h3>{{ i.name }}</h3>
        <p class="count">{{ i.checks.length }} vérification(s)</p>
        <ul v-if="i.checks.length" class="checks">
          <li v-for="c in i.checks" :key="c.id">{{ c.title }}</li>
        </ul>
      </li>
    </ul>
    <p v-else class="note mono-label">Aucune intégration enregistrée.</p>
  </section>
</template>

<style scoped>
.note {
  color: var(--navy-ink);
}
.error-box {
  border: 1px solid var(--status-bad);
  background: #fdf1ef;
  color: var(--navy-ink);
  padding: 14px 16px;
}
.grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  border-top: 1px solid var(--line);
  border-left: 1px solid var(--line);
}
.cell {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 24px;
  min-width: 0;
  color: var(--prussian);
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
}
.cell h3 {
  font-size: 24px;
}
.slug {
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--dash-muted);
}
.count {
  align-self: flex-start;
  padding: 3px 8px;
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--navy-ink);
}
.checks {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--navy-ink);
  overflow-wrap: anywhere;
}
.checks li::before {
  content: '— ';
  opacity: 0.5;
}
@media (max-width: 900px) {
  .grid {
    grid-template-columns: repeat(2, 1fr);
  }
}
@media (max-width: 600px) {
  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
