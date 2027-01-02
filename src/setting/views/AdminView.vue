<script setup lang="ts">
import {ElButton} from 'element-plus';
import {watch, triggerRef, computed, shallowRef, onBeforeUnmount} from 'vue';
import OperationDialog from '../../components/OperationDialog.vue';
import type {Operation} from '../../components/OperationDialog.vue';
import {notify} from '../../components/notifications.ts';
import type {AdminPageContext} from '../page.ts';
import type {AdminApi} from '../api.ts';
import {AdminStore} from '../store.ts';

const props = defineProps<{
    api: AdminApi;
    section: 'users' | 'invites' | 'resources';
}>();
const operation = shallowRef<Operation | null>(null);
const store = new AdminStore(props.api);
const s = shallowRef(store);
watch(() => s.value.loading || s.value.writing ? '' : s.value.notice, message => {
    if (message) notify(message, store.error ? 'error' : 'info');
}, {flush: 'sync'});
const panel: AdminPageContext['panel'] = shallowRef(null);
const busy = computed(() => s.value.loading || s.value.writing || !!panel.value?.busy);
let alive = true;

const controller = new AbortController();
store.onChange = () => triggerRef(s);
onBeforeUnmount(() => {
    alive = false;
    controller.abort();
    store.destroy();
});
defineExpose({busy, refresh: () => panel.value ? panel.value.refresh() : store.refresh()});
void store.go({kind: props.section});

function confirm(title: string, message: string, label: string, action: () => Promise<unknown>) {
    store.clearSecret();
    operation.value = {title, message, label, action};
}

const context: AdminPageContext = {s, panel, signal: controller.signal, confirm, isAlive: () => alive};
</script>
<template>
  <div class="admin" :aria-busy="busy">
    <ElButton v-if="s.error" @click="store.refresh()">重试</ElButton>
    <slot v-if="section==='invites'" name="invites" :context="context"/>
    <slot v-else-if="section==='users'" name="users" :context="context"/>
    <slot v-else-if="!s.error" name="resources" :context="context" :quota="s.quota" :overview="s.overview"/>
    <OperationDialog v-if="operation" :operation="operation" @close="operation=null"/>
  </div>
</template>
