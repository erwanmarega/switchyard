<script setup lang="ts">
// Shared dashboard section header: "01 / LABEL" mono kicker, pixel title, optional description
// (default slot) and actions aligned right (actions slot).
withDefaults(
  defineProps<{
    titleId: string
    title: string
    label: string
    index?: string
    level?: 1 | 2
  }>(),
  { index: undefined, level: 2 },
)
</script>

<template>
  <header class="section-head">
    <div class="titles">
      <p class="kicker mono-label">
        <template v-if="index">{{ index }} / </template>{{ label }}
      </p>
      <component :is="`h${level}`" :id="titleId" class="title">{{ title }}</component>
      <p v-if="$slots.default" class="desc"><slot /></p>
    </div>
    <div v-if="$slots.actions" class="actions"><slot name="actions" /></div>
  </header>
</template>

<style scoped>
.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px 24px;
  margin-bottom: 24px;
}
.titles {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.kicker {
  color: var(--prussian);
  opacity: 0.8;
}
.title {
  font-size: clamp(28px, 3.4vw, 40px);
  color: var(--prussian);
  overflow-wrap: anywhere;
}
.desc {
  max-width: 60ch;
  font-size: 14px;
  line-height: 1.5;
  color: var(--dash-muted);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
