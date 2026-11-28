<script lang="ts" setup>
import {computed} from 'vue';
import {ElButton} from 'element-plus';
import type {ManagedQuota, Storage} from '../../protocol.ts';
import {committedUsage} from '../../protocol.ts';
import {formatBytes} from '../../../components/quantity.ts';
import {dateText} from '../../../components/table.ts';

const props = defineProps<{ quota: ManagedQuota; storage: Storage }>();
const emit = defineEmits<{ quota: []; budget: [] }>();
const storageFacts = computed(() => {
    const v = props.storage;
    return [
        ['内容预算', formatBytes(v.content_budget_bytes)],
        ['已计费物理内容（P）', formatBytes(v.retained_bytes)],
        ['预留（R）', formatBytes(v.reserved_bytes)],
        ['P + R', formatBytes(committedUsage(v))],
        ['待回收（T, P 的子集）', `${formatBytes(v.pending_gc_bytes)} / ${v.pending_gc_objects} 个对象`],
        ['正在删除（T 的子集）', `${formatBytes(v.deleting_bytes)} / ${v.deleting_objects} 个对象`],
        ['隔离（P 的子集）', `${formatBytes(v.quarantined_bytes)} / ${v.quarantined_objects} 个对象`],
        ['不可用（P 的子集）', `${formatBytes(v.unavailable_bytes)} / ${v.unavailable_objects} 个对象`],
        ['实例节点', `已用 ${v.used_nodes} / 预留 ${v.reserved_nodes} / 上限 ${v.node_limit}`],
        ['磁盘采样', v.disk_status === 'AVAILABLE' ? `可用 ${formatBytes(v.free_bytes!)}；安全余量 ${formatBytes(v.safety_margin_bytes!)}；采样于 ${dateText(v.sampled_at)}` : '暂不可用（不是零剩余空间）']
    ];
});
</script>

<template>
  <h3>公共空间配额</h3>
  <dl>
    <template
            v-for="[label,value] in [['上限',quota.quota.limit],['已用',quota.quota.used],['预留',quota.quota.reserved]] as const"
            :key="label">
      <dt>{{ label }}</dt>
      <dd>{{ formatBytes(value.bytes) }} / {{ value.nodes }} 个节点</dd>
    </template>
  </dl>
  <ElButton @click="emit('quota')">修改配额</ElButton>
  <h3 class="budget">实例存储预算</h3>
  <dl>
    <template v-for="fact in storageFacts" :key="fact[0]">
      <dt>{{ fact[0] }}</dt>
      <dd>{{ fact[1] }}</dd>
    </template>
  </dl>
  <ElButton @click="emit('budget')">修改内容预算</ElButton>
</template>

<style scoped>
dl {
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  gap: 8px;
  font-size: 14px;
}

dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.budget {
  margin-top: 20px;
}
</style>
