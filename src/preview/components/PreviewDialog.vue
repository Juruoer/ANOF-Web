<script setup lang="ts">
import {onScopeDispose, ref, shallowRef, watch} from 'vue';
import {ElButton, ElDialog} from 'element-plus';
import {ArrowLeft, ArrowRight, Back, Download} from '@element-plus/icons-vue';
import {ApiError} from '../../api/errors.ts';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import type {Capabilities} from '../../server/protocol.ts';
import {inspectPreview, previewEnabled, previewPath, readText, readImage, type Preview} from '../api.ts';
import type {PreviewItem} from '../navigation.ts';
import {ImageError} from '../image.ts';
import ImagePreview from './ImagePreview.vue';
import MediaPreview from './MediaPreview.vue';
import TextPreview from './TextPreview.vue';

const props = defineProps<{initial: PreviewItem; capabilities: Capabilities; share?: string; blocked: boolean}>();
const emit = defineEmits<{close: []; unauthorized: []}>();
const item = shallowRef(props.initial);
defineExpose({item});
const previous = shallowRef<PreviewItem | null>(null), next = shallowRef<PreviewItem | null>(null);
const navigationError = ref(false);
const image = shallowRef<Blob>();
const media = shallowRef<Preview>();
const text = shallowRef<Awaited<ReturnType<typeof readText>>>();
const error = shallowRef<{message: string; action: 'download' | 'return' | 'retry' | 'media'}>();
const revision = ref(0);
let controller = new AbortController();

function close() {
    controller.abort();
    if (!props.blocked) item.value.show();
    emit('close');
}

function failed(cause: unknown) {
    const status = cause instanceof ApiError ? cause.status : 0;
    if (status === 401) return emit('unauthorized');
    if (cause instanceof ImageError) {
        error.value = {message: cause.message, action: 'download'};
    } else if (status === 403 || status === 404) {
        error.value = {message: '文件不存在或已失效。', action: 'return'};
    } else if (cause instanceof ApiError && cause.code === 'MEDIA_UNSUPPORTED') {
        error.value = {message: '当前浏览器不支持该媒体格式。', action: 'download'};
    } else if (status === 415 || (cause instanceof ApiError && cause.code === 'INVALID_TEXT')) {
        error.value = {message: '该文件格式暂不支持预览。', action: 'download'};
    } else {
        const message = status === 429 ? '当前下载任务过多，请稍后重试。'
            : status === 503 ? '服务繁忙，请稍后重试。'
            : status === 412 || status === 416 ? '文件内容已变化，请重新读取。' : '预览加载失败，请重试。';
        // A native media error can indicate a rejected range or an unsupported codec.
        error.value = media.value && (!status || status === 429 || status === 503)
            ? {message: status ? message : '媒体加载失败，请重试或下载原文件。', action: 'media'}
            : {message, action: 'retry'};
    }
}

function neighbours(signal: AbortSignal) {
    navigationError.value = false;
    const current = item.value;
    for (const direction of [-1, 1] as const) {
        const target = direction === 1 ? next : previous;
        target.value = null;
        void current.adjacent(direction, signal).then(result => {
            if (!signal.aborted) target.value = result;
        }).catch(cause => {
            if (signal.aborted) return;
            if (cause instanceof ApiError && cause.status === 401) emit('unauthorized');
            else navigationError.value = true;
        });
    }
}

watch([item, revision], async () => {
    controller.abort();
    controller = new AbortController();
    const {signal} = controller;
    text.value = image.value = media.value = error.value = undefined;
    neighbours(signal);
    try {
        const current = item.value;
        if (current.verify) {
            const message = await current.verify(signal);
            if (signal.aborted) return;
            if (message) {
                error.value = {message, action: 'return'};
                return;
            }
        }
        const meta = await inspectPreview(previewPath(current.id, props.share), current.size, signal);
        if (signal.aborted) return;
        if (!previewEnabled(meta, props.capabilities)) {
            error.value = {message: '该文件格式暂不支持预览。', action: 'download'};
            return;
        }
        if (meta.type.startsWith('image/')) {
            const blob = await readImage(meta, signal);
            if (!signal.aborted) image.value = blob;
            return;
        }
        if (meta.type !== 'text/plain') {
            media.value = meta;
            return;
        }
        const content = await readText(meta, signal);
        if (signal.aborted) return;
        if (!content.text) error.value = {message: '该文件为空。', action: 'download'};
        else text.value = content;
    } catch (cause) {
        if (!signal.aborted) failed(cause);
    }
}, {immediate: true});
onScopeDispose(() => controller.abort());
</script>

<template>
  <ElDialog :model-value="true" fullscreen append-to-body class="preview-dialog" :inert="blocked" title="文件预览"
            :show-close="false" :close-on-click-modal="false" @close="close">
    <template #header>
      <div class="bar">
        <ElButton text :icon="Back" aria-label="返回" @click="close"/>
        <strong :title="item.name">{{ item.name }}</strong>
        <ElButton v-if="navigationError" text type="primary" @click="neighbours(controller.signal)">重新读取相邻文件</ElButton>
        <ElButton text :icon="ArrowLeft" :disabled="!previous" @click="previous && (item=previous)">上一项</ElButton>
        <ElButton text :disabled="!next" @click="next && (item=next)">下一项 <ArrowRight class="arrow"/></ElButton>
      </div>
    </template>
    <div v-if="error" class="fallback">
      <p>{{ error.message }}</p>
      <div v-if="error.action==='download' || error.action==='media'">
        <ElButton v-if="error.action==='media'" @click="revision++">重试</ElButton>
        <ElButton v-if="item.action" @click="item.action.run()">{{ item.action.label }}</ElButton>
        <ElButton type="primary" :icon="Download" @click="item.download()">下载</ElButton>
      </div>
      <ElButton v-else-if="error.action==='return'" @click="close">返回</ElButton>
      <ElButton v-else @click="revision++">重试</ElButton>
    </div>
    <ImagePreview v-else-if="image" :key="item.id" :item="item" :blob="image"
                  @invalid="failed(new ImageError('图片数据无效或浏览器无法解码。'))"/>
    <MediaPreview v-else-if="media" :key="item.id" :item="item" :meta="media" @failed="failed"/>
    <TextPreview v-else-if="text" :key="item.id" :item="item" :text="text.text" :truncated="text.truncated"/>
    <div v-else class="loading"><Placeholder :lines="8"/></div>
  </ElDialog>
</template>

<style scoped>
:global(.el-dialog.preview-dialog) {
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
}
:global(.preview-dialog > .el-dialog__header) { padding: 0; }
:global(.preview-dialog:fullscreen > .el-dialog__header) {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  background: linear-gradient(to bottom, rgb(0 0 0 / 72%), rgb(0 0 0 / 46%) 55%, transparent);
  transition: opacity .18s;
}
:global(.preview-dialog:fullscreen:has(.dock.hidden:not(:hover)) > .el-dialog__header:not(:hover):not(:focus-within)) {
  opacity: 0;
  pointer-events: none;
}
:global(.preview-dialog > .el-dialog__body) { flex: 1; min-height: 0; position: relative; }
.bar { display: flex; align-items: center; padding: 12px 20px; gap: 10px; border-bottom: 1px solid var(--line); }
.bar strong { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 17px; }
.bar .el-button { margin: 0; }
:global(.preview-dialog:fullscreen .bar) {
  border: 0;
  color: white;
  text-shadow: 0 1px 4px black;
}
:global(.preview-dialog:fullscreen .bar .el-button) {
  --el-button-bg-color: rgb(0 0 0 / 32%);
  --el-button-text-color: white;
  --el-button-border-color: transparent;
  --el-fill-color-light: #44526b;
  --el-fill-color: #52617a;
  --el-button-hover-bg-color: var(--el-fill-color-light);
  --el-button-hover-text-color: white;
  --el-button-hover-border-color: transparent;
  --el-button-disabled-bg-color: transparent;
  --el-button-disabled-text-color: rgb(255 255 255 / 55%);
  --el-button-disabled-border-color: transparent;
}
.arrow { width: 1em; margin-left: 6px; }
.fallback {
  display: grid;
  height: 100%;
  grid-template-rows: 1fr auto auto 2fr;
  justify-items: center;
  text-align: center;
  overflow: auto;
  font-size: 16px;
}
.fallback > p { grid-row: 2; margin: 0 0 16px; }
.fallback > :last-child { grid-row: 3; }
.loading { padding: 32px 5vw; }
</style>
