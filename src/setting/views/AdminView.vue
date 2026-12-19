<script setup lang="ts">
import {watch, triggerRef, computed, shallowRef, onBeforeUnmount} from 'vue';
import OperationDialog from '../../components/OperationDialog.vue';
import type {Operation} from '../../components/OperationDialog.vue';
import LimitsDialog from '../components/LimitsDialog.vue';
import {notify} from '../../components/notifications.ts';
import type {AdminApi} from '../api.ts';
import {AdminStore} from '../store.ts';
import type {ManagedQuota} from '../protocol.ts';

const props = defineProps<{
    api: AdminApi;
    section: 'users' | 'invites' | 'resources';
}>();
const operation = shallowRef<Operation | null>(null), quota = shallowRef<{
        title: string;
        value: ManagedQuota;
    } | null>(null);
const store = new AdminStore(props.api);
const s = shallowRef(store);
watch(() => s.value.loading || s.value.writing ? '' : s.value.notice, message => {
    if (message) notify(message, store.error ? 'error' : 'info');
}, {flush: 'sync'});
const busy = computed(() => s.value.loading || s.value.writing);
let alive = true;

const controller = new AbortController();
store.onChange = () => triggerRef(s);
onBeforeUnmount(() => {
    alive = false;
    controller.abort();
    store.destroy();
});
defineExpose({busy, refresh: () => store.refresh()});
void store.go({kind: props.section});

function confirm(title: string, message: string, label: string, action: () => Promise<unknown>) {
    store.clearSecret();
    operation.value = {title, message, label, action};
}

function editQuota(title: string, value: ManagedQuota) {
    quota.value = {title, value};
}
const context = {s, signal: controller.signal, confirm, editQuota, isAlive: () => alive};

async function saveQuota(values: string[]) {
    const before = quota.value!.value;
    await s.value.run(() => s.value.api.setQuota(before, values[0]!, values[1]!), '配额上限已更新。');
    quota.value = null;
}
</script>
<template>
  <div class="admin" :aria-busy="busy">
    <p v-if="busy">{{ s.writing ? '正在处理，请勿重复提交。' : '正在读取…' }}</p>
    <slot v-if="section==='invites'" name="invites" :context="context"/>
    <template v-else-if="!busy && !s.error">
      <slot v-if="section==='users'" name="users" :context="context"/>
      <slot v-else-if="s.quota && s.storage" name="resources" :context="context" :quota="s.quota" :storage="s.storage"/>
    </template>
    <OperationDialog v-if="operation" :operation="operation" @close="operation=null"/>
    <LimitsDialog v-if="quota" :title="quota.title" :quota="quota.value.quota"
                  :fields="[['字节上限',quota.value.quota.limit.bytes],['节点上限',quota.value.quota.limit.nodes]]"
                  :save="saveQuota" @close="quota=null"/>
  </div>
</template>
