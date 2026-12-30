<script setup lang="ts">
import {triggerRef, computed, ref, shallowRef, watch, onBeforeUnmount} from 'vue';
import {ElButton, ElProgress, ElTooltip} from 'element-plus';
import {Edit, ArrowDown, ArrowUp, Close, VideoPause, VideoPlay, Top, Upload} from '@element-plus/icons-vue';
import DriveOperationDialog, {type DriveOperation} from '../../components/drive/DriveOperationDialog.vue';
import type {DriveApi} from '../../drive/api.ts';
import OperationDialog from '../../components/OperationDialog.vue';
import type {Operation} from '../../components/OperationDialog.vue';
import {createUploadNotices} from '../upload-notices.ts';
import {ApiError, describeFailure} from '../../api/errors.ts';
import {notify} from '../../components/notifications.ts';
import {formatBytes, quotaPercent} from '../../components/quantity.ts';
import type {TransferStore, Progress} from '../store.ts';

const props = defineProps<{
    store: TransferStore | null;
    gated: boolean;
    drive: DriveApi | null;
}>();
// A row moving under the pointer must not leave a tooltip blocking the next row.
const actionTip = {enterable: false, popperStyle: {pointerEvents: 'none'}} as const;
const hidden = ref(false), collapsed = ref(false), operation = shallowRef<Operation | null>(null);
const notices = createUploadNotices(notify);
let unsubscribe = () => {
}, outcome = () => {
}, previous: unknown;
const current = shallowRef(props.store);
watch(() => props.store, next => {
    current.value = next;
    const value = next;
    unsubscribe();
    outcome();
    notices.clear();
    hidden.value = false;
    collapsed.value = false;
    previous = undefined;
    unsubscribe = value?.subscribe(() => {
        triggerRef(current);
        if (previous !== value.progress) {
            hidden.value = false;
            previous = value.progress;
        }
    }) ?? (() => {
    });
    outcome = value?.onOutcome((name, kind) => notices.add(name, kind)) ?? (() => {
    });
}, {immediate: true});
watch(() => current.value?.capacityNotice, message => {
    if (message) notify(message, 'warning');
});
watch(() => current.value?.busy ? '' : current.value?.notice, message => {
    if (message) notify(message);
}, {flush: 'sync'});
onBeforeUnmount(() => {
    unsubscribe();
    outcome();
    notices.clear();
});
const panelItems = computed(() => {
    const store = current.value;
    if (!store) return [];
    const remaining = new Set(store.progress);
    const ready: Progress[] = [], paused: Progress[] = [];
    for (const job of store.panelQueue) {
        if (!job.record || job.progress.terminal || !remaining.delete(job.progress)) continue;
        (job.paused ? paused : ready).push(job.progress);
    }
    return [...ready, ...paused, ...remaining];
});

const disabled = computed(() => props.gated || !navigator.locks);
const job = (p: Progress) => current.value?.queue.find(j => j.progress === p);

async function perform(action: () => Promise<unknown> | void) {
    if (disabled.value)
        return;
    const owner = current.value;
    try {
        await action();
    } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        if (owner && current.value === owner && !props.gated)
            notify(e instanceof ApiError ? describeFailure(e) : e instanceof Error ? e.message : '操作未确认，请核对上传记录。', 'warning');
    }
}

const target = shallowRef<DriveOperation>();
let picker: AbortController | undefined;
function closePicker() {
    picker?.abort();
    target.value = undefined;
}
onBeforeUnmount(closePicker);
async function editTarget(item: Progress) {
    const owner = current.value, selected = job(item);
    if (!owner || !selected || !props.drive || disabled.value) return;
    closePicker();
    picker = new AbortController();
    const {signal} = picker;
    const draft: DriveOperation = {
        title: '修改目标', name: selected.name, initial: selected.parent_id, label: '确认',
        action: (name, node) => perform(() => owner.changeTarget(selected, node!, name))
    };
    target.value = {...draft, reading: true};
    try {
        const spaces = await props.drive.spaces(signal);
        if (!signal.aborted) target.value = {...draft, spaces: selected.record ? spaces.filter(s => s.id === selected.space_id) : spaces};
    } catch (error) {
        if (signal.aborted) return;
        closePicker();
        notify(describeFailure(error), 'error');
    }
}

function remove(item: Progress) {
    if (disabled.value) {
        notify('当前身份或浏览器状态不允许操作。', 'warning');
        return;
    }
    if (!item.upload_id) {
        void perform(() => current.value!.cancelItem(item));
        return;
    }
    if (item.terminal) {
        current.value!.dismiss(item);
        return;
    }
    operation.value = {
        title: '取消上传',
        message: `是否取消上传 ${item.name}？`,
        label: '确认',
        action: async () => {
            await perform(() => current.value!.cancelItem(item));
        }
    };
}
</script>
<template>
  <template v-if="current&&current.progress.length">
    <ElButton v-if="hidden" class="upload-panel-reopen" :icon="Upload" aria-label="显示上传面板"
              @click="hidden=false"/>
    <aside v-else class="upload-panel" aria-label="上传悬浮面板">
      <header>
        <span>上传进度 {{ current.progress.filter(p => p.state === '上传完成').length }}/{{
            current.progress.length
          }}</span>
        <div class="panel-header-actions">
          <ElButton text :icon="collapsed?ArrowUp:ArrowDown"
                    :aria-label="collapsed?'展开上传进度':'收起上传进度'"
                    :aria-expanded="!collapsed" aria-controls="upload-panel-details"
                    @click="collapsed=!collapsed"/>
          <ElButton text :icon="Close" class="panel-close" aria-label="关闭上传面板" @click="hidden=true"/>
        </div>
      </header>
      <div v-if="!collapsed" id="upload-panel-details" class="upload-panel-details">
        <ul>
          <li v-for="(item,index) in panelItems" :key="item.client_upload_id??index">
            <strong :title="`${item.name} · ${item.state}`">{{ item.state === '名称冲突' ? '名称冲突 · ' + item.name : item.upload_id ? item.name : '待登记 · ' + item.name }}</strong>
            <ElProgress :percentage="quotaPercent(item.confirmed,item.size)" :show-text="false"
                        :aria-label="`${item.name} 确认字节进度`"/>
            <span class="upload-bytes"
                  :title="item.state">{{ formatBytes(item.confirmed) }} / {{
                formatBytes(item.size)
              }}</span>
            <div class="upload-item-actions">
              <ElTooltip v-bind="actionTip" v-if="item.state==='名称冲突'" content="修改目标">
                <ElButton text :icon="Edit" :disabled="disabled" :aria-label="`修改目标：${item.name}`" @click="editTarget(item)"/>
              </ElTooltip>
              <ElTooltip v-bind="actionTip" v-else-if="!item.upload_id&&current.registrationPaused&&job(item)" content="继续登记">
                <ElButton text :icon="VideoPlay" :disabled="disabled" :aria-label="`继续登记：${item.name}`"
                          @click="perform(()=>current!.continueJob(job(item)!))"/>
              </ElTooltip>
              <ElTooltip v-bind="actionTip" v-if="current.canPrioritize(item)" content="优先上传">
                <ElButton text :icon="Top" :disabled="disabled" :aria-label="`优先上传：${item.name}`"
                          @click="perform(()=>current!.prioritize(job(item)!))"/>
              </ElTooltip>
              <ElTooltip v-bind="actionTip" v-if="!item.terminal&&['正在准备','正在上传','等待上传'].includes(item.state)"
                         content="暂停上传">
                <ElButton text :icon="VideoPause" :disabled="disabled" :aria-label="`暂停：${item.name}`"
                          @click="job(item)?current.pauseJob(job(item)!):current.pause()"/>
              </ElTooltip>
              <ElTooltip v-bind="actionTip" v-if="!item.terminal&&item.state==='已暂停'" content="继续上传">
                <ElButton text :icon="VideoPlay" :disabled="disabled" :aria-label="`继续：${item.name}`"
                          @click="perform(()=>current!.continueFromPanel(item))"/>
              </ElTooltip>
              <ElTooltip v-bind="actionTip" :content="item.state==='名称冲突'?'取消':!item.upload_id?'移除待登记文件':item.terminal?'移出面板':'取消上传'">
                <span>
                  <ElButton text :icon="Close" :aria-label="item.state==='名称冲突' ? `取消：${item.name}` : `移除：${item.name}`" @click="remove(item)"/>
                </span>
              </ElTooltip>
            </div>
          </li>
        </ul>
        <div class="upload-panel-actions">
          <a href="#/transfers">打开上传历史</a>
        </div>
      </div>
    </aside>
  </template>
  <DriveOperationDialog v-if="target && drive" :operation="target" :drive="drive" @close="closePicker"/>
  <OperationDialog v-if="operation" :operation="operation" @close="operation=null"/>
</template>

<style scoped>
.upload-panel {
  position: fixed;
  right: 24px;
  bottom: 20px;
  width: 640px;
  z-index: 50;
  background: var(--anof-light-surface-color);
  border: 1px solid var(--anof-light-palette-43-color);
  border-radius: 12px;
  box-shadow: 0 10px 36px var(--anof-light-palette-44-color);
  max-width: calc(100vw - 48px);
}

.upload-panel header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--anof-light-palette-45-color);
}

.upload-panel-details {
  padding: 0 12px 12px;
  max-height: 55vh;
  overflow: auto;
}

.upload-panel-details p {
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.upload-panel ul {
  list-style: none;
  padding: 0;
  margin: 0;
}

.upload-panel li {
  border-top: 1px solid var(--anof-light-palette-45-color);
  padding: 10px 0;
  display: grid;
  grid-template-columns: minmax(80px, 1fr) 110px 140px 104px;
  align-items: center;
  gap: 10px;
}

.upload-panel li strong {
  display: block;
  overflow-wrap: anywhere;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 13px;
  font-weight: 500;
  min-width: 0;
}

.upload-panel-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.upload-panel-actions .el-button + .el-button {
  margin-left: 0;
}

.upload-panel-reopen {
  position: fixed;
  right: 24px;
  bottom: 20px;
  z-index: 50;
}

.panel-header-actions {
  display: flex;
  gap: 2px;
  margin-left: auto;
}

.panel-header-actions .el-button + .el-button, .upload-item-actions .el-button + .el-button {
  margin-left: 0;
}

.panel-close:hover {
  background: var(--anof-light-close-hover-color) !important;
  color: var(--anof-light-surface-color) !important;
}

.upload-bytes {
  font-size: 11px;
  white-space: nowrap;
  text-align: right;
}

.upload-item-actions {
  display: flex;
  justify-content: flex-end;
  gap: 4px;
}

.upload-item-actions .el-button {
  width: 32px;
  padding: 5px;
}

.upload-panel .el-progress {
  min-width: 0;
}
</style>
