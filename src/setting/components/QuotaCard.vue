<script setup lang="ts">
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {ElProgress} from 'element-plus';
import {formatBytes, quotaPercent} from '../../components/quantity.ts';
import type {Quota} from '../../drive/protocol.ts';

defineProps<{
    title: string;
    quota?: Quota;
}>();
const quantities = [['limit', '上限'], ['used', '已用'], ['reserved', '上传预留']] as const;
</script>
<template>
  <article class="quota-card" :aria-label="title">
    <strong>{{ title }}</strong>
    <Placeholder v-if="!quota" class="meter"/>
    <ElProgress v-else :percentage="quotaPercent(quota.used.bytes,quota.limit.bytes)"/>
    <dl>
      <template v-for="[key,label] in quantities" :key="key">
        <dt>{{ label }}</dt>
        <dd v-if="quota">{{ formatBytes(quota[key].bytes) }} · {{ quota[key].nodes }} 个节点</dd>
        <dd v-else><Placeholder/></dd>
      </template>
    </dl>
    <p v-if="quota?.limit.bytes==='0'">字节额度为零；是否可创建节点仍由服务器核对。</p>
  </article>
</template>

<style scoped>
.quota-card {
  padding: 22px;
  border: 1px solid var(--anof-light-palette-27-color);
  border-radius: 8px;
}

.meter, .quota-card .el-progress {
  margin: 16px 0;
}

.quota-card dl {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  gap: 12px;
  font-size: 14px;
}

.quota-card dt {
  color: var(--anof-light-palette-24-color);
}

.quota-card dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
