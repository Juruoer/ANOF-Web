<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref} from 'vue';
import {ElButton} from 'element-plus';
import {FullScreen, RefreshLeft, RefreshRight, ScaleToOriginal, ZoomIn, ZoomOut} from '@element-plus/icons-vue';
import PreviewToolbar from './PreviewToolbar.vue';
import type {PreviewItem} from '../navigation.ts';
import {PIXEL_LIMIT} from '../image.ts';

const props = defineProps<{item: PreviewItem; blob: Blob}>();
const emit = defineEmits<{invalid: []}>();
const url = URL.createObjectURL(props.blob);
const stage = ref<HTMLElement>();
const width = ref(0), height = ref(0), scale = ref(1), angle = ref(0);
const x = ref(0), y = ref(0), fitting = ref(true);
const rotated = computed(() => Math.abs(angle.value % 180) === 90);
const w = computed(() => rotated.value ? height.value : width.value);
const h = computed(() => rotated.value ? width.value : height.value);
const minScale = computed(() => Math.min(0.05, fitScale()));
const maxScale = computed(() => Math.max(1, Math.min(16, 32768 / Math.max(w.value, h.value))));
const drag = ref<{id: number; dx: number; dy: number}>();

function fitScale() {
    if (!stage.value || !width.value) return 1;
    return Math.min(1, stage.value.clientWidth / w.value, stage.value.clientHeight / h.value);
}
function clamp() {
    if (!stage.value) return;
    const dx = Math.max(0, (w.value * scale.value - stage.value.clientWidth) / 2);
    const dy = Math.max(0, (h.value * scale.value - stage.value.clientHeight) / 2);
    x.value = Math.max(-dx, Math.min(dx, x.value));
    y.value = Math.max(-dy, Math.min(dy, y.value));
}
function reset(fit: boolean) {
    fitting.value = fit;
    x.value = y.value = 0;
    scale.value = fit ? fitScale() : 1;
}
function loaded(event: Event) {
    const image = event.target as HTMLImageElement;
    width.value = image.naturalWidth;
    height.value = image.naturalHeight;
    if (width.value * height.value > PIXEL_LIMIT) return emit('invalid');
    reset(true);
}
function zoom(factor: number, px = 0, py = 0) {
    const next = Math.min(maxScale.value, Math.max(minScale.value, scale.value * factor));
    fitting.value = false;
    x.value = px + (x.value - px) * next / scale.value;
    y.value = py + (y.value - py) * next / scale.value;
    scale.value = next;
    clamp();
}
function wheel(event: WheelEvent) {
    const box = stage.value!.getBoundingClientRect();
    zoom(event.deltaY < 0 ? 1.2 : 1/1.2, event.clientX - box.left - box.width/2, event.clientY - box.top - box.height/2);
}
function rotate(step: number) {
    angle.value = (angle.value + step) % 360;
    if (fitting.value) reset(true);
    else clamp();
}
function start(event: PointerEvent) {
    if (event.button !== 0 || !event.isPrimary) return;
    stage.value!.setPointerCapture(event.pointerId);
    drag.value = {id: event.pointerId, dx: event.clientX - x.value, dy: event.clientY - y.value};
}
function move(event: PointerEvent) {
    const point = drag.value;
    if (!point || point.id !== event.pointerId) return;
    x.value = event.clientX - point.dx;
    y.value = event.clientY - point.dy;
    clamp();
}
const observer = new ResizeObserver(() => fitting.value ? reset(true) : clamp());
onMounted(() => observer.observe(stage.value!));
onBeforeUnmount(() => {
    observer.disconnect();
    URL.revokeObjectURL(url);
});
</script>

<template>
  <div ref="stage" class="image-stage" :class="{dragging: drag}" @wheel.prevent="wheel"
       @dblclick="reset(!fitting)" @pointerdown="start" @pointermove="move" @lostpointercapture="drag=undefined">
    <img :src="url" :alt="item.name" draggable="false" @load="loaded" @error="emit('invalid')"
         :style="{visibility: width ? 'visible':'hidden', transform: 'translate('+x+'px,'+y+'px) rotate('+angle+'deg) scale('+scale+')'}"/>
  </div>
  <PreviewToolbar :item="item" :pinned="!!drag">
    <ElButton text :icon="ZoomOut" aria-label="缩小" :disabled="scale<=minScale" @click="zoom(0.8)"/>
    <span class="readout">{{ Math.round(scale*100) }}%</span>
    <ElButton text :icon="ZoomIn" aria-label="放大" :disabled="scale>=maxScale" @click="zoom(1.25)"/>
    <ElButton text :icon="RefreshLeft" aria-label="逆时针旋转" @click="rotate(-90)"/>
    <ElButton text :icon="RefreshRight" aria-label="顺时针旋转" @click="rotate(90)"/>
    <ElButton text :icon="ScaleToOriginal" @click="reset(false)">原始大小</ElButton>
    <ElButton text :icon="FullScreen" @click="reset(true)">适应窗口</ElButton>
  </PreviewToolbar>
</template>

<style scoped>
.image-stage {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: #10151e;
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.image-stage:has(+ .dock.hidden:not(:hover)) { cursor: none; }
.dragging { cursor: grabbing; }
img { flex: none; max-width: none; max-height: none; pointer-events: none; }
</style>
