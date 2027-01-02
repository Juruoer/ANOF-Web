<script setup lang="ts">
import {computed, ref, watch} from 'vue';
import {ElButton, ElInput, ElSelect} from 'element-plus';
import ElOption from '../../components/SelectOption.ts';
import 'element-plus/es/components/select/style/css';
import 'element-plus/es/components/option/style/css';
import DataTable from '../../components/DataTable.vue';
import {dateText, type TableOptions, type Column} from '../../components/table.ts';
import {notify} from '../../components/notifications.ts';
import type {ApiClient} from '../../api/client.ts';
import {catalog, categories, defaultFilters, type Activity, type Scope} from '../activity.ts';
import {useActivity} from '../useActivity.ts';

const props = defineProps<{client: ApiClient; scope: Scope; extraColumns?: Column<Activity>[]; blocked: boolean}>();
const {rows, detail, loading, error, pagination, apply, refresh} = useActivity(props.client, () => props.scope);
const draft = ref(defaultFilters());
const title = computed(() => props.scope === 'audit' ? '管理记录' : '安全记录');
const types = computed(() => Object.entries(catalog(props.scope)));
const groups = computed(() => [...new Set(types.value.map(([, [group]]) => group))]);
const choices = computed(() => types.value.filter(([, [group]]) => !draft.value.category || group === draft.value.category));
watch(() => props.scope, () => { draft.value = defaultFilters(); });
watch(choices, options => {
    if (!options.some(([type]) => type === draft.value.type)) draft.value.type = '';
});
watch(error, message => { if (message) notify(message, 'error'); });
const table = computed<TableOptions<Activity>>(() => ({
    label: title.value, rows: rows.value, pagination: pagination.value,
    emptyText: error.value ? '读取失败，请调整条件或重新查询。' : '没有符合条件的记录。',
    columns: [
        {key: 'time', label: '时间', width: 184, value: row => dateText(row.time)},
        {key: 'category', label: '分类', width: 110, value: row => row.category},
        {key: 'type', label: '类型', value: row => row.label},
        ...(props.extraColumns ?? [])
    ],
    actionsWidth: 100,
    actions: row => [{label: '详情', run: () => { detail.value = row; }}]
}));

function search(reset = false) {
    if (props.blocked) return;
    if (reset) draft.value = defaultFilters();
    const filters = draft.value;
    try {
        void apply({...filters, limit: Number(filters.limit), user: filters.user.trim().toLowerCase()});
    } catch {
        notify('请检查起止日期、用户 ID 和每页条数（1 至 200）。', 'warning');
    }
}
defineExpose({refresh, busy: loading});
</script>

<template>
  <div v-if="detail">
    <dl>
      <dt>事件 ID</dt><dd>{{ detail.id }}</dd>
      <dt>时间</dt><dd>{{ dateText(detail.time) }}.{{ detail.time.slice(20, 26) }}</dd>
      <dt>分类</dt><dd>{{ detail.category }}</dd>
      <dt>类型</dt><dd>{{ detail.label }}</dd>
      <template v-for="column in extraColumns" :key="column.key">
        <dt>{{ column.label }}</dt><dd>{{ column.value(detail) }}</dd>
      </template>
      <template v-for="(value, label) in detail.fields" :key="label">
        <dt>{{ label }}</dt><dd><bdi>{{ value }}</bdi></dd>
      </template>
    </dl>
    <ElButton @click="detail=undefined">返回列表</ElButton>
  </div>
  <div v-else>
    <div class="filters">
      <ElSelect :model-value="draft.category || 'all'" aria-label="记录分类"
                @update:model-value="draft.category=$event==='all' ? '' : $event">
        <ElOption value="all" label="全部分类"/>
        <ElOption v-for="group in groups" :key="group" :value="group" :label="categories[group]"/>
      </ElSelect>
      <ElSelect :model-value="draft.type || 'all'" aria-label="记录类型"
                @update:model-value="draft.type=$event==='all' ? '' : $event">
        <ElOption value="all" label="全部类型"/>
        <ElOption v-for="[type, schema] in choices" :key="type" :value="type" :label="schema[1]"/>
      </ElSelect>
      <label>开始日期<ElInput v-model="draft.from" type="date" aria-label="开始日期"/></label>
      <label>结束日期<ElInput v-model="draft.to" type="date" aria-label="结束日期"/></label>
      <ElInput v-if="scope==='audit'" v-model="draft.user" class="user" @keydown.enter.prevent.stop="search()" aria-label="用户 ID" placeholder="操作者或目标用户 ID" clearable/>
      <label>每页条数<ElInput v-model="draft.limit" class="limit" type="number" min="1" max="200" @keydown.enter.prevent.stop="search()" aria-label="每页条数"/></label>
      <ElButton type="primary" :disabled="blocked" @click="search()">查询</ElButton>
      <ElButton :disabled="blocked" @click="search(true)">重置</ElButton>
    </div>
    <p v-if="scope!=='audit'">登录失败记录可能延迟、合并或缺失，记录条数不代表实际失败次数。</p>
    <DataTable :options="table" :loading="loading && !rows.length" :refreshing="loading && !!rows.length"/>
  </div>
</template>

<style scoped>
.filters, .filters label { display: flex; align-items: center; gap: 8px; }
.filters { flex-wrap: wrap; }
.filters label { white-space: nowrap; }
.filters .el-select { width: 12rem; }
.filters .user { width: 21rem; }
.filters .limit { width: 6rem; }
.filters .el-button { margin: 0; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 12px 24px; }
dd { margin: 0; overflow-wrap: anywhere; }
</style>
