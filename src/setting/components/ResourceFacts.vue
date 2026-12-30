<script setup lang="ts">
import Placeholder from '../../components/skeleton/Placeholder.vue';
defineProps<{facts: Record<string, string | number | undefined>}>();
</script>
<template>
  <dl>
    <template v-for="(value, label) in facts" :key="label">
      <dt>{{ label }}</dt>
      <dd v-if="value!==undefined">{{ value }}</dd>
      <dd v-else><Placeholder/></dd>
    </template>
  </dl>
</template>
<style scoped>
dl {
  display: grid;
  grid-template-columns: minmax(9rem, 14rem) minmax(0, 1fr);
  gap: 10px;
  font-size: 14px;
}
dd { margin: 0; overflow-wrap: anywhere; }
</style>
