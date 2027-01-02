<script setup lang="ts">
import {ElLink} from 'element-plus';
import 'element-plus/es/components/link/style/css';
defineProps<{name: string; disabled?: boolean}>();
defineEmits<{open: []}>();
</script>

<template>
  <template v-if="disabled">{{ name }}</template>
  <ElLink v-else role="button" tabindex="0" @click="$emit('open')" @keydown.enter.prevent="$emit('open')"
          @keydown.space.prevent="$emit('open')">{{ name }}</ElLink>
</template>

<style scoped>
.el-link { max-width: 100%; font: inherit; vertical-align: baseline; }
.el-link :deep(.el-link__inner) { display: block; overflow: hidden; text-overflow: ellipsis; }
</style>
