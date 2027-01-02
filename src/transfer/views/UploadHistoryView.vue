<script setup lang="ts">
import {watch, triggerRef, computed, ref, shallowRef, onMounted, onBeforeUnmount} from 'vue';
import Dialog from '../../components/Dialog.vue';
import UploadDialog from '../../components/upload/UploadDialog.vue';
import {ElButton, ElProgress} from 'element-plus';
import {downloadFile} from '../../drive/download.ts';
import type {Capabilities} from '../../server/protocol.ts';
import FileName from '../../preview/components/FileName.vue';
import PreviewDialog from '../../preview/components/PreviewDialog.vue';
import {previewItem, type PreviewItem} from '../../preview/navigation.ts';
import DataTable from '../../components/DataTable.vue';
import DriveOperationDialog from '../../components/drive/DriveOperationDialog.vue';
import type {DriveOperation} from '../../components/drive/DriveOperationDialog.vue';
import {dateText} from '../../components/table.ts';
import type {TableOptions, RowAction} from '../../components/table.ts';
import {formatBytes, quotaPercent} from '../../components/quantity.ts';
import {notify} from '../../components/notifications.ts';
import {ApiError, describeFailure} from '../../api/errors.ts';
import type {Sort} from '../../api/pagination.ts';
import type {DriveApi} from '../../drive/api.ts';
import type {Node} from '../../drive/protocol.ts';
import type {TransferStore, Progress} from '../store.ts';
import type {Upload, RecordValue} from '../protocol.ts';
import {terminal} from '../protocol.ts';

const props = defineProps<{
    store: TransferStore;
    drive: DriveApi;
    capabilities: Capabilities;
    blocked: boolean;
    verificationFailed: boolean;
}>();
const preview = shallowRef<PreviewItem>();
watch(() => props.verificationFailed, failed => { if (failed) preview.value = undefined; });
const rows = shallowRef<Upload[]>([]), local = shallowRef<RecordValue[]>([]), revision = ref(0), error = ref(''),
    next = ref<string | null>(null), sort = ref<Sort>({by: 'created_at', order: 'desc'}),
    cursors = ref<(string | undefined)[]>([undefined]);
const operation = shallowRef<DriveOperation | null>(null), repeat = shallowRef<Upload | null>(null),
    repeatTarget = shallowRef<Node>(), resumeRecord = shallowRef<RecordValue | null>(null),
    file = shallowRef<File | null>(null), working = ref(false);
const hashed = ref<number | null>(0);
let attempt = 0;
const foreign = shallowRef(new Set<string>());
watch(error, message => {
    if (message) notify(message, 'error');
});
const supported = Boolean(navigator.locks);
let alive = true, epoch = 0, lastRevision = -1, snapshot = '', again = false;
const reading = ref(false), replacing = ref(true), refreshing = ref(false);
let loading: Promise<void> | undefined;
const controller = new AbortController();
const store = shallowRef(props.store);

function load(): Promise<void> {
    if (loading) {
        again = true;
        return loading;
    }
    reading.value = true;
    loading = (async () => {
        do {
            again = false;
            await readPage();
        } while (again && alive);
    })().finally(() => {
        loading = undefined;
        reading.value = false;
        replacing.value = refreshing.value = false;
    });
    return loading;
}

async function readPage() {
    const token = ++epoch;
    try {
        let records: RecordValue[];
        try {
            records = await props.store.records.list(props.store.api.binding);
        } catch {
            throw Error('本地恢复记录不可用或损坏；不会清空或创建替代上传。');
        }
        const page = await props.store.api.list(cursors.value.at(-1), controller.signal, undefined, sort.value);
        const owners = await props.store.foreignOwners(records.map(r => r.client_upload_id));
        if (!alive || token !== epoch)
            return;
        local.value = records;
        foreign.value = owners;
        if (props.store.requestFileFor) {
            const requested = props.store.requestFileFor;
            props.store.requestFileFor = null;
            void perform(() => continueUpload(requested));
        }
        const value = JSON.stringify(page);
        if (snapshot !== value) {
            snapshot = value;
            rows.value = page.items;
            next.value = page.next_cursor;
        }
        replacing.value = false;
        error.value = '';
    } catch (e) {
        if (alive && token === epoch) {
            snapshot = '';
            rows.value = [];
            next.value = null;
            error.value = e instanceof ApiError ? describeFailure(e) : e instanceof Error ? e.message : describeFailure(e);
        }
    }
}

function previousPage() {
    if (reading.value || cursors.value.length < 2) return;
    replacing.value = true;
    cursors.value.pop();
    void load();
}

function nextPage() {
    if (reading.value || !next.value) return;
    replacing.value = true;
    cursors.value = [...cursors.value.slice(-4), next.value];
    void load();
}

function refresh() {
    refreshing.value = true;
    if (error.value) replacing.value = true;
    epoch++;
    cursors.value = [undefined];
    snapshot = '';
    return load();
}

defineExpose({refresh, busy: replacing});
const unsubscribe = props.store.subscribe(() => {
    revision.value++;
    triggerRef(store);
    if (lastRevision !== props.store.revision || props.store.requestFileFor) {
        lastRevision = props.store.revision;
        void load();
    }
});
onMounted(() => {
    if (!supported) notify('浏览器不支持 Web Locks，已禁用上传写入和恢复。', 'warning');
    void load();
});
onBeforeUnmount(() => {
    alive = false;
    epoch++;
    controller.abort();
    unsubscribe();
    closeResume();
});
const item = (u: Upload) => store.value.progress.find(p => p.upload_id === u.id);

function status(u: Upload) {
    if (u.state === 'READY' && u.last_error === 'NAME_CONFLICT') return '名称冲突';
    if (u.state === 'COMPLETED')
        return '上传完成';
    if (u.state === 'CANCELLED')
        return '已取消';
    if (['FAILED', 'EXPIRED'].includes(u.state))
        return '上传失败';
    return item(u)?.state ?? '已暂停';
}

async function perform(action: () => Promise<unknown> | void) {
    try {
        await action();
    } catch (e) {
        if (alive && !(e instanceof DOMException && e.name === 'AbortError')) notify(e instanceof ApiError ? describeFailure(e) : e instanceof Error ? e.message : describeFailure(e), 'warning');
    } finally {
        if (alive)
            void load();
    }
}

function confirm(title: string, message: string, label: string, action: () => Promise<unknown>) {
    operation.value = {
        title, message, label, action: async () => {
            await perform(action);
        }
    };
}

async function continueUpload(u: Upload) {
    if (!alive || working.value || resumeRecord.value) return;
    if (u.state === 'FAILED' || u.state === 'EXPIRED') return reupload(u);
    if (terminal(u.state)) return props.store.observeTerminal(u);
    const job = props.store.queue.find(j => j.progress === item(u));
    if (job) return props.store.continueJob(job, controller.signal);
    const record = local.value.find(r => r.client_upload_id === u.client_upload_id);
    if (!record) throw Error('此任务不在当前页面管理，请在原页面操作。');
    if (props.store.retained(record)) return props.store.continueRetained(record, controller.signal);
    resumeRecord.value = record;
    file.value = null;
}

const targetRead = shallowRef<AbortController>();

function closeTarget() {
    targetRead.value?.abort();
    targetRead.value = undefined;
    operation.value = null;
    repeat.value = null;
    repeatTarget.value = undefined;
}

async function prepareTarget(read: (signal: AbortSignal) => Promise<void>) {
    const request = new AbortController();
    targetRead.value = request;
    const signal = AbortSignal.any([controller.signal, request.signal]);
    try {
        await read(signal);
    } catch (error) {
        if (signal.aborted) return;
        closeTarget();
        throw error;
    } finally {
        if (targetRead.value === request) targetRead.value = undefined;
    }
}

async function retarget(u: Upload) {
    const r = local.value.find(r => r.client_upload_id === u.client_upload_id);
    if (!r) throw Error('缺少本地创建责任，请在原页面处理。');
    const draft: DriveOperation = {
        title: '修改完成目标',
        initial: u.parent_id,
        name: u.name,
        label: '使用所选目录再次完成',
        action: (name, target) => perform(() => props.store.retarget(r, target!, name))
    };
    operation.value = {...draft, reading: true};
    await prepareTarget(async signal => {
        const spaces = await props.drive.spaces(signal);
        if (!signal.aborted) operation.value = {...draft, spaces: spaces.filter(s => s.id === u.space_id)};
    });
}

async function reupload(u: Upload) {
    repeat.value = u;
    await prepareTarget(async signal => {
        const current = await props.store.api.get(u.id, signal);
        signal.throwIfAborted();
        if (!['FAILED', 'EXPIRED'].includes(current.state))
            throw Error(`${u.name}：重新上传需要失败或过期状态，实际为 ${current.state}。`);
        await props.store.observeTerminal(current);
        signal.throwIfAborted();
        let target: Node | undefined;
        if (current.target_path.status === 'available') {
            target = await props.drive.node(current.parent_id, signal).catch(() => undefined);
            signal.throwIfAborted();
        }
        if (!target) notify('原目标不可用，请选择新目标或取消重传。', 'warning');
        repeatTarget.value = target;
        repeat.value = current;
    });
}

function available(u: Upload): u is Upload & {result_node_id: string} {
    return u.state === 'COMPLETED' && !!u.result_node_id && !u.result_deleted_at;
}

async function verifyResult(u: Upload, signal: AbortSignal) {
    if (!available(u)) return '历史文件已删除。';
    const node = await props.drive.node(u.result_node_id, signal);
    if (node.kind !== 'file' || node.space_id !== u.space_id || node.sha256 !== u.actual_sha256)
        return '文件与上传记录不一致，请在文件管理中核对。';
}

function previewFiles(uploads: Upload[]) {
    return uploads.filter(available).map(upload => ({
        id: upload.result_node_id, kind: 'file' as const, name: upload.name, size: upload.length, upload,
        verify: (signal: AbortSignal) => verifyResult(upload, signal)
    }));
}

function openResult(u: Upload) {
    if (!props.capabilities.preview || props.blocked || replacing.value || refreshing.value) return;
    const items = previewFiles(rows.value);
    const file = items.find(entry => entry.upload.id === u.id);
    if (!file) return;
    const order = sort.value, cursor = cursors.value.at(-1);
    preview.value = previewItem({
        async read(token, signal) {
            const page = await props.store.api.list(token, signal, undefined, order);
            return {items: previewFiles(page.items), next_cursor: page.next_cursor};
        },
        show(page) {
            if (page.cursor === cursor || order !== sort.value) return;
            epoch++;
            replacing.value = true;
            cursors.value = [...page.previous.slice(-4), page.cursor];
            void load();
        },
        download: entry => void downloadResult(entry.upload),
        action: () => undefined
    }, {items, cursor, previous: cursors.value.slice(0, -1), next_cursor: next.value}, file);
}

async function downloadResult(u: Upload): Promise<void> {
    if (!available(u) || props.blocked) return;
    try {
        const message = await verifyResult(u, controller.signal);
        if (!alive || props.blocked) return;
        if (message) {
            notify(message, 'warning');
            return;
        }
        downloadFile(u.result_node_id);
    } catch (e) {
        if (alive) notify(e instanceof ApiError && e.status === 404
            ? '文件不可用，可能已移入回收站或被删除，请检查回收站。' : describeFailure(e), 'warning');
    }
}

function actions(u: Upload): RowAction[] {
    if (u.state === 'COMPLETED')
        return [{
            label: '下载',
            run: () => downloadResult(u),
            disabled: !available(u),
            reason: '历史文件已删除。'
        }, {
            label: '删除记录',
            run: () => confirm('删除记录', '是否删除此上传记录？已上传的文件将保留。', '确认删除记录', () => props.store.deleteHistory(u.id))
        }];
    if (u.state === 'CANCELLED')
        return [{
            label: '删除记录',
            run: () => confirm('删除记录', '取消已确认，删除其历史记录。', '确认删除记录', () => props.store.deleteHistory(u.id))
        }];
    if (terminal(u.state))
        return [{
            label: '重新上传', run: () => {
                void perform(() => reupload(u));
            }
        }, {
            label: '删除记录',
            run: () => confirm('删除记录', '是否删除此上传记录？', '确认删除记录', () => props.store.deleteHistory(u.id))
        }];
    const p = item(u), job = props.store.queue.find(j => j.progress === p),
        disabled = !supported || foreign.value.has(u.client_upload_id) || (!p && !local.value.some(r => r.client_upload_id === u.client_upload_id)),
        reason = '无法操作，此任务不在当前页面管理，请在原设备或页面操作。';
    const cancel: RowAction = {
        label: '取消上传',
        disabled,
        reason,
        run: () => confirm('取消上传', `是否取消上传 ${u.name}？`, '确认', () => p ? props.store.cancelItem(p) : props.store.deleteHistory(u.id, true))
    };
    if (u.state === 'READY' && u.last_error)
        return [{
            label: '修改完成目标', disabled, reason, run: () => {
                void perform(() => retarget(u));
            }
        }, cancel];
    if (status(u) === '正在上传' || (p?.state === '等待上传' && !props.store.canPrioritize(p)))
        return [{
            label: '暂停上传', disabled, reason, run: () => {
                if (job)
                    props.store.pauseJob(job);
                else
                    props.store.pause();
            }
        }, cancel];
    if (status(u) === '等待上传')
        return [{
            label: '优先上传', disabled, reason, run: () => {
                void perform(() => props.store.prioritize(job!));
            }
        }, {
            label: '暂停上传', disabled, reason, run: () => {
                if (job)
                    props.store.pauseJob(job);
            }
        }, cancel];
    return [{
        label: '继续上传', disabled, reason, run: () => {
            void perform(() => continueUpload(u));
        }
    }, cancel];
}

const options = computed<TableOptions<Upload>>(() => {
    void revision.value;
    return ({
        label: '上传历史',
        pagination: {
            hasPrevious: !reading.value && cursors.value.length > 1,
            hasNext: !reading.value && next.value !== null,
            previousPage, nextPage,
        },
        rows: rows.value,
        sort: sort.value,
        onSort: value => {
            replacing.value = true;
            sort.value = value;
            void refresh();
        },
        columns: [{key: 'name', label: '名称', sortable: true, value: u => u.name}, {
            key: 'size',
            label: '大小',
            sortable: true,
            value: u => formatBytes(u.length)
        }, {key: 'status', label: '状态', sortable: true, value: status}, {
            key: 'path',
            label: '目标位置',
            value: u => u.target_path.status === 'available' ? '/' + u.target_path.segments.join('/') : '目标不可用'
        }, {key: 'created_at', label: '加入时间', sortable: true, value: u => dateText(u.created_at)}, {
            key: 'completed_at',
            label: '完成时间',
            sortable: true,
            value: u => dateText(u.state === 'COMPLETED' ? u.terminal_at : null)
        }],
        actions
    });
});

function batch(action: 'start' | 'pause' | 'cancel') {
    const selected = rows.value.map(u => item(u)).filter((p): p is Progress => !!p && !p.terminal && (action === 'start' ? p.state === '已暂停' : action === 'pause' ? ['正在上传', '等待上传'].includes(p.state) : true));
    confirm(`全部${action === 'start' ? '开始' : action === 'pause' ? '暂停' : '取消'}`, `仅处理当前页符合条件的 ${selected.length} 个本页任务，其他任务跳过。`, '确认操作', async () => {
        if (!selected.length) {
            notify('本页没有可操作的任务。');
            return;
        }
        const report = await props.store.batchPage(selected, action);
        if (alive) notify(report);
    });
}

function closeResume() {
    attempt++;
    if (file.value) props.store.discardSelection(file.value);
    file.value = null;
    resumeRecord.value = null;
    working.value = false;
    hashed.value = 0;
}

async function resume() {
    if (!resumeRecord.value || !file.value || working.value) return;
    const current = ++attempt;
    working.value = true;
    hashed.value = 0;
    try {
        const u = await props.store.resume(resumeRecord.value, file.value, {
            signal: controller.signal,
            progress: offset => { if (current === attempt) hashed.value = offset; }
        });
        if (!alive || current !== attempt) return;
        closeResume();
        if (terminal(u.state)) notify(`${u.name}：${status(u)}，无需继续上传。`, 'warning');
    } finally {
        if (current === attempt) working.value = false;
    }
}

function selectFile(next?: File) {
    if (working.value || !next) return;
    if (file.value) props.store.discardSelection(file.value);
    file.value = next;
}

function choose(event: Event) {
    const input = event.target as HTMLInputElement;
    selectFile(input.files?.[0]);
    input.value = '';
}

const cleanupCandidate = computed(() => {
    if (local.value.length < 64 && !store.value.recordsFull) return undefined;
    return local.value.filter(r => terminal(r.state)).sort((a, b) => a.updated_at.localeCompare(b.updated_at))[0];
});

function clearRecord(r: RecordValue) {
    confirm('删除本地记录', `${r.name}：清除此浏览器的记录，服务器历史和文件将保留。`, '确认删除本地记录', async () => {
        await props.store.forget(r);
        if (alive) notify('本地记录已删除。');
    });
}
</script>
<template>
  <div class="transfers" aria-label="上传管理">
    <div class="selection-toolbar" :inert="replacing || refreshing || !!error">
      <ElButton :disabled="!supported" @click="batch('start')">全部开始</ElButton>
      <ElButton :disabled="!supported" @click="batch('pause')">全部暂停</ElButton>
      <ElButton :disabled="!supported" @click="batch('cancel')">全部取消</ElButton>
    </div>
    <ElButton v-if="error && !replacing" @click="refresh">重试</ElButton>
    <DataTable v-else :options="options" :loading="replacing" :refreshing="refreshing">
      <template #name="{row}">
        <FileName :disabled="!capabilities.preview || !available(row)" :name="row.name" @open="openResult(row)"/>
      </template>
    </DataTable>
    <PreviewDialog v-if="preview" :capabilities="capabilities" :initial="preview" :blocked="blocked" @close="preview=undefined"
                   @unauthorized="drive.client.onUnauthenticated()"/>
    <ElButton v-if="cleanupCandidate" :disabled="store.busy||!supported" @click="clearRecord(cleanupCandidate)">
      释放最早已结束的本地记录名额
    </ElButton>
    <article
            v-for="r in local.filter(r => !r.upload_id && !rows.some(u => u.client_upload_id === r.client_upload_id) && !store.queue.some(j => j.progress.client_upload_id === r.client_upload_id))"
            :key="r.client_upload_id">
      <span>{{ r.name }} · 尚未确认服务器是否接纳</span>
      <ElButton :disabled="store.busy||!supported" @click="perform(()=>store.inspect(r))">核对创建结果</ElButton>
      <ElButton :disabled="store.busy||!supported" @click="clearRecord(r)">仅删除本地记录</ElButton>
    </article>
    <DriveOperationDialog v-if="operation" :operation="operation" :drive="drive" @close="closeTarget"/>
    <UploadDialog v-if="repeat" :drive="drive" :store="store" v-bind="repeatTarget?{fixed:repeatTarget}:{}"
                  :repeat="repeat" :reading="!!targetRead" @close="closeTarget"/>
    <Dialog v-if="resumeRecord" :model-value="true" title="继续上传" :busy="working" :confirm-disabled="!file"
            @update:model-value="!working && closeResume()" @confirm="perform(resume)">
      <label>
        重新选择原文件
        <input type="file" :disabled="working" @change="choose"/>
      </label>
      <div class="upload-drop" @dragover.prevent @drop.prevent="selectFile($event.dataTransfer?.files[0])">拖放原文件到此处</div>
      <p v-if="file">{{ file.name }}</p>
      <template v-if="working">
        <span v-if="hashed === null">正在核对服务器上传状态…</span>
        <template v-else>
          <span>正在校验文件，已校验 {{ formatBytes(String(hashed)) }} / {{ formatBytes(resumeRecord.size) }}</span>
          <ElProgress :percentage="quotaPercent(String(hashed), resumeRecord.size)"/>
        </template>
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.transfers {
  font-size: 14px;
}

.transfers > button {
  margin: 8px 5px 8px 0;
}
</style>
