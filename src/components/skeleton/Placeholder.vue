<script setup lang="ts">
import {ElSkeleton, ElSkeletonItem} from 'element-plus';
import 'element-plus/es/components/skeleton/style/css';
import 'element-plus/es/components/skeleton-item/style/css';

withDefaults(defineProps<{lines?: number; delay?: number}>(), {lines: 1, delay: 200});
</script>

<template>
  <ElSkeleton animated :throttle="delay" aria-hidden="true">
    <template #template>
      <slot>
        <ElSkeletonItem v-for="line in lines" :key="line" variant="text"/>
      </slot>
    </template>
  </ElSkeleton>
</template>
