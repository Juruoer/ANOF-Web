<script setup lang="ts" generic="T extends {id: string; name: string}">
import {computed} from 'vue';
import {ArrowRight} from '@element-plus/icons-vue';
import {ElBreadcrumb, ElBreadcrumbItem} from 'element-plus';
import type {Space} from '../../drive/protocol.ts';
import 'element-plus/es/components/breadcrumb/style/css';
import 'element-plus/es/components/breadcrumb-item/style/css';

const props = defineProps<{ path: readonly T[]; spaceKind?: Space['kind'] | undefined }>();
const rootLabel = computed(() => props.spaceKind === 'private' ? '个人空间' : props.spaceKind === 'public' ? '公共空间' : '空间根目录');
const emit = defineEmits<{ open: [node: T] }>();
</script>

<template>
  <ElBreadcrumb :separator-icon="ArrowRight">
    <ElBreadcrumbItem v-for="(node, index) in path" :key="node.id"
                      :aria-current="index === path.length - 1 ? 'page' : undefined">
      <button v-if="index < path.length - 1" type="button" class="el-breadcrumb__inner is-link"
              @click="emit('open', node)">{{ node.name || rootLabel }}
      </button>
      <template v-else>{{ node.name || rootLabel }}</template>
    </ElBreadcrumbItem>
  </ElBreadcrumb>
</template>

<style scoped>
button {
  padding: 0;
  border: 0;
  background: transparent;
}
</style>
