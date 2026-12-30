<script setup lang="ts">
import {onBeforeUnmount, ref, shallowRef} from 'vue';
import {ElButton, ElInput} from 'element-plus';
import Dialog from '../../components/Dialog.vue';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {notify} from '../../components/notifications.ts';
import {formatBytes} from '../../components/quantity.ts';
import {ApiError, describeFailure} from '../../api/errors.ts';
import {protectedAction} from '../../auth/protected.ts';
import type {Quota} from '../../drive/protocol.ts';
import {inputQuantity} from '../protocol.ts';
import type {AdminApi} from '../api.ts';

const props = defineProps<{api: AdminApi; kind: 'defaults' | 'public' | 'budget'; space: string}>();
const emit = defineEmits<{close: []; changed: []}>();
const {kind, api} = props;
const [title, success, labels] = ({
    defaults: ['修改默认配额', '默认配额已更新。', ['个人空间字节上限', '个人空间节点上限', '公共贡献字节上限', '公共贡献节点上限']],
    public: ['公共空间配额', '配额上限已更新。', ['字节上限', '节点上限']],
    budget: ['修改内容预算', '内容预算已更新。', ['内容预算（字节）']]
} as const)[kind];
const controller = new AbortController();
const {signal} = controller;
const reading = ref(false), busy = ref(false), values = ref<string[]>([]);
const quota = shallowRef<Quota>();
const save = shallowRef<(values: string[]) => Promise<unknown>>();
onBeforeUnmount(() => controller.abort());

async function read() {
    reading.value = true;
    save.value = undefined;
    try {
        if (kind === 'defaults') {
            const {limits, etag} = await api.quotaDefaults(signal);
            signal.throwIfAborted();
            values.value = [limits.private.bytes, limits.private.nodes, limits.contribution.bytes, limits.contribution.nodes];
            save.value = v => api.quotaDefaults(signal, {etag, limits: {
                private: {bytes: v[0]!, nodes: v[1]!}, contribution: {bytes: v[2]!, nodes: v[3]!}
            }});
        } else if (kind === 'budget') {
            const before = await api.storage(signal);
            signal.throwIfAborted();
            values.value = [before.content_budget_bytes];
            save.value = v => api.setStorage(before, v[0]!);
        } else {
            const before = await api.quota({space: props.space, user: null}, signal);
            signal.throwIfAborted();
            quota.value = before.quota;
            values.value = [before.quota.limit.bytes, before.quota.limit.nodes];
            save.value = v => api.setQuota(before, v[0]!, v[1]!);
        }
    } catch (error) {
        if (!signal.aborted) notify(describeFailure(error), 'error');
    } finally {
        reading.value = false;
    }
}
void read();

async function submit() {
    if (busy.value || !save.value || signal.aborted) return;
    let checked: string[];
    try {
        checked = values.value.map(inputQuantity);
        if (kind === 'defaults' && (checked[1] === '0' || checked[3] === '0')) throw new ApiError('local');
    } catch {
        notify(kind === 'defaults' ? '请填写规范整数，字节至少为 0，节点至少为 1，最大为 9223372036854775807。' : '请填写有效的非负整数。', 'warning');
        return;
    }
    busy.value = true;
    try {
        await save.value(checked);
        if (signal.aborted) return;
        notify(success, 'success');
        emit('changed');
        emit('close');
    } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && (error.status === 412 || error.kind === 'unknown')) {
            await read();
            if (signal.aborted) return;
            emit('changed');
        }
        notify(describeFailure(error), 'error');
    } finally {
        busy.value = false;
    }
}
</script>

<template>
  <Dialog :model-value="true" :title="title" :busy="busy" :reading="reading" :confirm-disabled="!save"
          @close="controller.abort(); emit('close')" @confirm="protectedAction(() => void submit())">
    <p v-if="kind==='defaults'">只影响之后注册的用户。字节上限为 0 表示没有可用容量，节点上限至少为 1。</p>
    <Placeholder v-if="reading" :lines="labels.length"/>
    <ElButton v-else-if="!save" @click="read">重试</ElButton>
    <template v-else>
      <dl v-if="quota">
        <template v-for="[label,value] in [['上限',quota.limit],['已用',quota.used],['预留',quota.reserved]] as const" :key="label">
          <dt>{{ label }}</dt><dd>{{ formatBytes(value.bytes) }} / {{ value.nodes }} 个节点</dd>
        </template>
      </dl>
      <label v-for="(label,index) in labels" :key="label">
        {{ label }}
        <ElInput v-model="values[index]" :aria-label="label" :disabled="busy" inputmode="numeric"/>
      </label>
    </template>
  </Dialog>
</template>

<style scoped>
dl { display: grid; grid-template-columns: 130px minmax(0, 1fr); gap: 8px; }
dd { margin: 0; overflow-wrap: anywhere; }
p { max-width: 28rem; }
</style>
