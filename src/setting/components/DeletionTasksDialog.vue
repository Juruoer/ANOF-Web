<script setup lang="ts">
import {computed, onBeforeUnmount, watch} from 'vue';
import {ElButton, ElRadioButton, ElRadioGroup} from 'element-plus';
import 'element-plus/es/components/radio-button/style/css';
import 'element-plus/es/components/radio-group/style/css';
import Dialog from '../../components/Dialog.vue';
import DataTable from '../../components/DataTable.vue';
import {dateText, type TableOptions} from '../../components/table.ts';
import {notify} from '../../components/notifications.ts';
import type {AdminApi} from '../api.ts';
import {useDeletionTasks, type TaskRow} from '../useDeletionTasks.ts';

const {api} = defineProps<{api: AdminApi}>();
const emit = defineEmits<{close: []}>();
const {filter, loading, error, rows, next, previous, refresh, reload, nextPage, previousPage, cancel} = useDeletionTasks(api);
watch(filter, refresh, {immediate: true, flush: 'sync'});
watch(error, message => { if (message) notify(message, 'error'); });
onBeforeUnmount(cancel);

const states = {PROCESSING: '处理中', BLOCKED: '受阻', COMPLETED: '已完成'};
const phases = {TRANSFERS: '处理传输', PRIVATE_TREE: '清理个人空间', FINALIZE: '最后清理', DONE: '已完成'};
const reasons = {STORAGE_UNAVAILABLE: '存储暂不可用，服务端将重试', INTEGRITY_ERROR: '完整性错误，需管理员检查实例'};
const options = computed<TableOptions<TaskRow>>(() => ({
    label: '正在注销的用户', rows: rows.value,
    emptyText: error.value ? '读取失败' : `没有${states[filter.value]}的注销任务`,
    columns: [
        {key: 'login_name', label: '登录名', value: t => t.login_name ?? t.user_id},
        {key: 'state', label: '状态', value: t => states[t.state]},
        {key: 'phase', label: '阶段', value: t => phases[t.phase]},
        {key: 'accepted_at', label: '受理时间', value: t => dateText(t.accepted_at)},
        {key: 'updated_at', label: '更新时间', value: t => dateText(t.updated_at)},
        {key: 'reason', label: '受阻原因', value: t => t.reason ? reasons[t.reason] : '—'}
    ],
    pagination: {hasPrevious: !!previous.value.length, hasNext: !!next.value, previousPage, nextPage}
}));
</script>
<template>
  <Dialog :model-value="true" title="正在注销的用户" @update:model-value="emit('close')">
    <div class="task-filters">
      <ElRadioGroup v-model="filter" aria-label="注销状态">
        <ElRadioButton value="PROCESSING">处理中</ElRadioButton>
        <ElRadioButton value="BLOCKED">受阻</ElRadioButton>
      </ElRadioGroup>
      <ElButton text :loading="loading" @click="reload">刷新</ElButton>
    </div>
    <div class="tasks" :aria-busy="loading"><DataTable :options="options" :loading="loading && !rows.length" :refreshing="loading"/></div>
    <template #footer><ElButton @click="emit('close')">关闭</ElButton></template>
  </Dialog>
</template>
<style scoped>
.tasks { width: min(60rem, calc(100vw - 5rem)); }
.task-filters { display: flex; align-items: center; gap: 12px; }
</style>
