<script setup lang="ts">
import {computed} from 'vue';
import {ElButton, ElIcon, ElInput} from 'element-plus';
import {Document, Download, Folder} from '@element-plus/icons-vue';
import DataTable from '../../components/DataTable.vue';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import DirectoryBreadcrumb from '../../components/drive/DirectoryBreadcrumb.vue';
import type {TableOptions} from '../../components/table.ts';
import {formatBytes} from '../../components/quantity.ts';
import type {SharedEntry, SharedNode} from '../access.ts';
import {useVisit} from '../useVisit.ts';

const props = defineProps<{entry: SharedEntry; epoch: number; displayName: string | undefined}>();
const {visit, path, rows, busy, checking, failure, password, challenge, pagination, open, browse, download, start} =
    useVisit(() => props.entry, () => props.epoch);
const memberName = computed(() => visit.value?.viewer === 'anonymous' ? undefined : props.displayName);
const options = computed<TableOptions<SharedNode>>(() => ({
    label: '分享目录', emptyText: '目录为空。', rows: rows.value, pagination: pagination.value,
    columns: [
        {key: 'name', label: '名称', value: node => node.name},
        {key: 'kind', label: '类型', width: 120, value: node => node.kind === 'file' ? '文件' : '目录'},
        {key: 'size', label: '大小', width: 160, value: node => node.size === null ? '—' : formatBytes(node.size)}
    ]
}));
function ancestor(node: SharedNode) {
    const index = path.value.indexOf(node);
    if (index >= 0) void browse(path.value.slice(0, index + 1));
}
</script>

<template>
  <div class="shared">
    <header>
      <h1>ANOF 文件分享</h1>
      <span v-if="memberName">{{ memberName }} 已登录</span>
      <span v-else-if="visit?.viewer==='anonymous'">匿名访问</span>
      <a v-if="memberName || visit?.viewer==='member'" href="#/private/files">进入我的云盘</a>
      <a v-else href="#/login">登录</a>
    </header>
    <main :aria-busy="busy">
      <section v-if="failure">
        <h2>暂时无法打开分享</h2>
        <p role="alert">{{ failure }}</p>
        <ElButton v-if="entry.key" @click="start">重新读取分享</ElButton>
      </section>
      <form v-else-if="challenge" @submit.prevent="open">
        <h2>此分享需要访问密码</h2>
        <ElInput v-model="password" aria-label="访问密码" placeholder="请输入访问密码" type="password"
                 show-password autocomplete="off" :disabled="busy"/>
        <ElButton type="primary" native-type="submit" :disabled="!password || busy" :loading="busy">访问分享</ElButton>
      </form>
      <Placeholder v-else-if="!visit" :lines="4"/>
      <section v-else-if="visit.root.kind==='file'" class="file">
        <ElIcon :size="52"><Document/></ElIcon>
        <h2>{{ visit.root.name }}</h2>
        <span>{{ formatBytes(visit.root.size!) }}</span>
        <ElButton type="primary" :icon="Download" :loading="!!checking" @click="download(visit.root)">下载</ElButton>
      </section>
      <section v-else>
        <div class="path">
          <ElIcon><Folder/></ElIcon>
          <DirectoryBreadcrumb :path="path" aria-label="分享路径" @open="ancestor"/>
          <ElButton :disabled="busy || !!checking" @click="start">刷新分享</ElButton>
        </div>
        <DataTable :options="options" :loading="busy" :refreshing="!!checking">
          <template #actions="{row}">
            <ElButton v-if="row.kind==='directory'" @click="browse([...path, row])">打开目录</ElButton>
            <ElButton v-else :loading="checking===row.id" @click="download(row)">下载</ElButton>
          </template>
        </DataTable>
      </section>
    </main>
  </div>
</template>

<style scoped>
.shared {
  max-width: 1200px;
  margin: auto;
  padding: 0 var(--workspace-padding);
}
header, .path {
  display: flex;
  align-items: center;
  gap: 16px;
}
h1 { flex: 1; margin: 24px 0; font-size: 24px; }
.path .el-breadcrumb { flex: 1; line-height: 1.6; }
main {
  padding: 32px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  overflow-wrap: anywhere;
}
form, .file {
  display: grid;
  gap: 16px;
  justify-items: center;
  max-width: 420px;
  margin: 48px auto;
}
h2 { margin: 0; font-size: 20px; }
.file .el-icon { color: var(--el-color-primary); }
</style>
