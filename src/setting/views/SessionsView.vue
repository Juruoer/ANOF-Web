<script setup lang="ts">
import {computed, onScopeDispose, ref, shallowRef} from 'vue';
import {ElButton} from 'element-plus';
import type {ApiClient} from '../../api/client.ts';
import {ApiError, describeFailure} from '../../api/errors.ts';
import DataTable from '../../components/DataTable.vue';
import Dialog from '../../components/Dialog.vue';
import {notify} from '../../components/notifications.ts';
import {dateText, type TableOptions} from '../../components/table.ts';
import {listSessions, revokeSession, type Session} from '../sessions.ts';

const props = defineProps<{client: ApiClient; blocked: boolean}>();
const emit = defineEmits<{logout: []}>();
const controller = new AbortController();
const {signal} = controller;
onScopeDispose(() => controller.abort());
const data = shallowRef<Awaited<ReturnType<typeof listSessions>>>();
const target = shallowRef<Session | 'others'>();
const visible = ref(false), reading = ref(false), writing = ref(false);
const busy = computed(() => reading.value || writing.value || visible.value);
const table = computed<TableOptions<Session>>(() => ({
    label: '有效登录', rows: data.value?.items ?? [], emptyText: '读取失败，请刷新页面。',
    columns: [
        {key: 'name', label: '客户端', value: row => row.name ?? '—'},
        {key: 'platform', label: '平台', value: row => row.platform ?? '—'},
        {key: 'ip', label: '登录时 IP', value: row => row.ip},
        {key: 'mode', label: '登录方式', value: row => row.mode === 'cookie' ? 'Cookie' : 'Bearer'},
        {key: 'created', label: '登录时间', value: row => dateText(row.created), width: 180},
        {key: 'expires', label: '到期时间', value: row => dateText(row.expires), width: 180}
    ],
    actionsWidth: 140
}));

async function refresh() {
    if (busy.value || signal.aborted) return;
    reading.value = true;
    try {
        const result = await listSessions(props.client, signal);
        if (!signal.aborted) data.value = result;
    } catch (error) {
        data.value = undefined;
        if (!signal.aborted) notify(describeFailure(error), 'error');
    } finally {
        reading.value = false;
    }
}

function ask(row: Session | 'others') {
    if (busy.value || props.blocked) return;
    if (row !== 'others' && row.current) return emit('logout');
    target.value = row;
    visible.value = true;
}

async function confirm() {
    const selected = target.value;
    if (!selected || writing.value || props.blocked || !visible.value) return;
    writing.value = true;
    try {
        await revokeSession(props.client, selected);
        if (!signal.aborted) notify(selected === 'others' ? '已退出其他所有登录。' : '已退出指定登录。', 'success');
    } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.kind === 'unknown')
            notify('退出结果未确认，请核对刷新后的登录列表。', 'warning');
        else if (error instanceof ApiError && error.status === 404)
            notify('该登录已失效或不存在。', 'warning');
        else notify(describeFailure(error), 'error');
    } finally {
        writing.value = visible.value = false;
        target.value = undefined;
    }
    await refresh();
}

defineExpose({refresh, busy});
void refresh();
</script>

<template>
  <div class="session-summary">
    <span v-if="data">有效登录 {{ data.items.length }} 个，登录上限 {{ data.limit }} 个</span>
    <ElButton :disabled="blocked || busy || !data || data.items.length < 2" @click="ask('others')">退出其他所有登录</ElButton>
  </div>
  <DataTable :options="table" :loading="reading && !data" :refreshing="reading && !!data || writing">
    <template #actions="{row}">
      <ElButton text type="primary" :disabled="blocked || busy" @click="ask(row)">
        {{ row.current ? '退出当前登录' : '退出此登录' }}
      </ElButton>
    </template>
  </DataTable>
  <Dialog v-model="visible" :title="target==='others' ? '退出其他所有登录' : '退出指定登录'"
          :busy="writing" :confirm-disabled="blocked" @confirm="confirm">
    <p v-if="target==='others'">是否退出除当前登录外的所有登录，包括列表刷新后新增的登录？</p>
    <p v-else-if="target">是否退出 {{ dateText(target.created) }} 的登录（{{ target.name ?? '—' }}，{{ target.ip }}）？</p>
    <p>已获准的传输可能继续。</p>
  </Dialog>
</template>

<style scoped>
.session-summary {
  display: flex;
  align-items: center;
  gap: 16px;
}
</style>
