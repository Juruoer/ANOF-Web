<script setup lang="ts">
import {computed, onScopeDispose, ref, shallowRef} from 'vue';
import {ApiError, describeFailure} from '../../api/errors.ts';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import DataTable from '../../components/DataTable.vue';
import {notify} from '../../components/notifications.ts';
import {exactBytes} from '../../components/quantity.ts';
import {dateText, type TableOptions} from '../../components/table.ts';
import type {AdminApi} from '../api.ts';
import type {StorageStatistics} from '../statistics.ts';
import ResourceFacts from './ResourceFacts.vue';

const props = defineProps<{api: AdminApi}>();
const snapshot = shallowRef<StorageStatistics>();
const busy = ref(false), failure = ref(''), requestId = ref('');
const controller = new AbortController();
const {signal} = controller;
onScopeDispose(() => controller.abort());

async function refresh() {
    if (signal.aborted || busy.value) return;
    busy.value = true;
    failure.value = requestId.value = '';
    try {
        const result = await props.api.statistics(signal);
        if (!signal.aborted) snapshot.value = result;
    } catch (error) {
        if (signal.aborted) return;
        snapshot.value = undefined;
        if (error instanceof ApiError && error.status === 503 && error.code === 'QUERY_LIMIT_EXCEEDED') {
            failure.value = '存储统计查询工作量超出限制，请保留请求 ID 供排查。';
            requestId.value = error.requestId ?? '';
        } else failure.value = describeFailure(error);
        notify(failure.value, 'error');
    } finally {
        busy.value = false;
    }
}

type TreeRow = StorageStatistics['live'] & {id: string};
const files = computed<TableOptions<TreeRow>>(() => {
    const data = snapshot.value;
    return {
        label: '文件统计',
        rows: data ? [{id: '正常文件', ...data.live}, {id: '回收站', ...data.trash}, {id: '合计', ...data.total}] : [],
        columns: [
            {key: 'location', label: '位置', value: row => row.id},
            {key: 'files', label: '文件数', value: row => row.files},
            {key: 'directories', label: '目录数', value: row => row.directories},
            {key: 'logical', label: '逻辑大小', value: row => exactBytes(row.logical)}
        ]
    };
});

defineExpose({busy, refresh});
void refresh();
</script>

<template>
  <div :aria-busy="busy">
    <div v-if="failure" role="alert">
      <p>{{ failure }}</p>
      <p v-if="requestId">请求 ID：{{ requestId }}</p>
      <p>稍后可点击侧栏的“刷新页面”重新查询。</p>
    </div>
    <template v-else>
      <ResourceFacts :facts="{'快照时间': snapshot && dateText(snapshot.sampledAt)}"/>
      <h3>文件统计</h3>
      <p>目录数不含空间根目录。回收站中的文件仍占用空间。</p>
      <DataTable v-if="snapshot" :options="files" :refreshing="busy"/>
      <div v-else class="file-placeholder">
        <div><span v-for="column in files.columns" :key="column.key">{{ column.label }}</span></div>
        <Placeholder :lines="3"/>
      </div>
      <h3>内容复用</h3>
      <Placeholder v-if="!snapshot" :lines="5"/>
      <ResourceFacts v-else :facts="{
        '唯一对象数': snapshot.unique_objects,
        '唯一原文大小': exactBytes(snapshot.unique_bytes),
        '共享对象数': snapshot.shared_objects,
        '额外引用数': snapshot.extra_references,
        '节省空间': exactBytes(snapshot.saved_bytes)
      }"/>
      <p>复制文件可以共用存储对象。单独上传相同内容会创建新的对象。</p>
      <h3>存储占用</h3>
      <Placeholder v-if="!snapshot" :lines="7"/>
      <ResourceFacts v-else :facts="{
        '保留量': exactBytes(snapshot.retained_bytes),
        '待回收对象数': snapshot.pending_objects,
        '待回收量': exactBytes(snapshot.pending_bytes),
        '不可用量': exactBytes(snapshot.unavailable_bytes),
        '隔离量': exactBytes(snapshot.quarantined_bytes),
        '加密封装开销': exactBytes(snapshot.envelope_bytes),
        '索引开销': exactBytes(snapshot.index_bytes)
      }"/>
      <p>保留量已包含待回收、不可用和隔离部分。实际可释放的磁盘空间取决于清理结果。</p>
      <h3>上传占用</h3>
      <Placeholder v-if="!snapshot" :lines="4"/>
      <ResourceFacts v-else :facts="{
        '活动上传数': snapshot.active_uploads,
        '已确认量': exactBytes(snapshot.confirmed_upload_bytes),
        '未写入量': exactBytes(snapshot.unwritten_bytes),
        '物理预留量': exactBytes(snapshot.reserved_bytes)
      }"/>
      <p>物理预留量可能包含加密开销和上传结束后尚待清理的预留空间。</p>
    </template>
  </div>
</template>

<style scoped>
.file-placeholder { min-height: 160px; }
.file-placeholder > div:first-child { display: grid; grid-template-columns: repeat(4, 1fr); padding: 12px; }
h3 { margin-top: 20px; }
p { color: var(--muted); }
</style>
