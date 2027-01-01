<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref} from 'vue';
import {ElButton, ElIcon, ElSlider} from 'element-plus';
import 'element-plus/es/components/slider/style/css';
import {FullScreen, Headset, VideoPause, VideoPlay} from '@element-plus/icons-vue';
import {ApiError} from '../../api/errors.ts';
import {notify} from '../../components/notifications.ts';
import type {Preview} from '../api.ts';
import type {PreviewItem} from '../navigation.ts';
import {useCover} from '../useCover.ts';
import PreviewToolbar from './PreviewToolbar.vue';

const props = defineProps<{item: PreviewItem; meta: Preview}>();
const emit = defineEmits<{failed: [cause: unknown]}>();
const video = props.meta.type.startsWith('video/');
const media = ref<HTMLMediaElement>();
const playing = ref(false), muted = ref(false), volume = ref(100), speed = ref(1);
const time = ref(0), seeking = ref<number>(), duration = ref(0);
const fullscreen = ref(false), dragging = ref(false);
const {cover, idle, stop, release} = useCover(props.meta, () => emit('failed', new ApiError('rejected', 401)));
const events = new AbortController();
let clickTimer: ReturnType<typeof setTimeout>;
let dialog: HTMLElement;

function clock(value: number) {
    const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
    return (value >= 3600 ? pad(value/3600) + ':' : '') + pad(value/60 % 60) + ':' + pad(value % 60);
}
function metadata() {
    const el = media.value!;
    duration.value = Number.isFinite(el.duration) ? el.duration : 0;
    idle(el);
}
function failure() {
    if (events.signal.aborted) return;
    const error = media.value?.error;
    // Browsers do not expose the status of native media requests.
    emit('failed', error?.code === MediaError.MEDIA_ERR_DECODE ? new ApiError('rejected', 415) : error);
}
async function toggle() {
    const el = media.value!;
    if (!el.paused) return el.pause();
    stop();
    try {
        await el.play();
    } catch (cause) {
        if (events.signal.aborted || (cause instanceof DOMException && cause.name === 'AbortError')) return;
        if (cause instanceof DOMException && cause.name === 'NotAllowedError') notify('浏览器已阻止播放，请点击播放按钮。');
        else failure();
    }
}
function click() {
    clearTimeout(clickTimer);
    clickTimer = setTimeout(toggle, 230);
}
function seek(value: number | number[]) {
    seeking.value = undefined;
    if (typeof value === 'number' && media.value) media.value.currentTime = value;
}
function changeVolume(value: number | number[]) {
    if (typeof value !== 'number' || !media.value) return;
    media.value.volume = value / 100;
    media.value.muted = false;
}
function toggleMute() {
    const el = media.value!;
    if (!el.volume) {
        el.volume = 1;
        el.muted = false;
    } else el.muted = !el.muted;
}
function cycleSpeed() {
    const rates = [0.5, 0.75, 1, 1.25, 1.5, 2];
    media.value!.playbackRate = rates[(rates.indexOf(speed.value) + 1) % rates.length]!;
}
async function toggleScreen() {
    clearTimeout(clickTimer);
    try {
        if (document.fullscreenElement === dialog) await document.exitFullscreen();
        else await dialog.requestFullscreen();
    } catch {
        notify('浏览器无法切换全屏。');
    }
}
function shortcut(event: KeyboardEvent) {
    if (event.key === 'Escape' && fullscreen.value) {
        event.stopPropagation();
        void toggleScreen();
        return;
    }
    if (event.code !== 'Space' || event.altKey || event.ctrlKey || event.metaKey ||
        (event.target as Element).closest('button, input, textarea, select, a, [role="slider"], [contenteditable], [role="menu"]')) return;
    event.preventDefault();
    if (!event.repeat) void toggle();
}
onMounted(() => {
    const el = media.value!;
    dialog = el.closest<HTMLElement>('.preview-dialog')!;
    const {signal} = events;
    dialog.addEventListener('keydown', shortcut, {signal});
    document.addEventListener('fullscreenchange', () => { fullscreen.value = document.fullscreenElement === dialog; }, {signal});
    for (const event of ['pointerup', 'pointercancel', 'blur']) {
        window.addEventListener(event, () => { dragging.value = false; }, {signal});
    }
    if (!el.canPlayType(props.meta.type)) return emit('failed', new ApiError('rejected', 415));
    el.src = props.meta.url;
});
onBeforeUnmount(() => {
    events.abort();
    clearTimeout(clickTimer);
    if (document.fullscreenElement === dialog) void document.exitFullscreen().catch(() => {});
    const el = media.value!;
    el.pause();
    el.removeAttribute('src');
    el.load();
});
</script>

<template>
  <div class="media-stage" :class="{video}">
    <component :is="video ? 'video' : 'audio'" ref="media" preload="metadata" playsinline
               @loadedmetadata="metadata" @durationchange="metadata" @suspend="idle(media!)"
               @play="stop(); playing=true" @pause="playing=false" @timeupdate="time=media!.currentTime"
               @volumechange="volume=Math.round(media!.volume*100); muted=media!.muted"
               @ratechange="speed=media!.playbackRate" @error="failure" @click="click" @dblclick="toggleScreen"/>
    <ElIcon v-if="video && !playing" class="play" :size="70"><VideoPlay/></ElIcon>
    <img v-else-if="cover" class="cover" alt="专辑封面" :src="cover" @error="release"/>
    <div v-else-if="!video" class="cover record" aria-label="默认唱片封面" role="img">
      <ElIcon><Headset/></ElIcon>
    </div>
    <PreviewToolbar :item="item" :pinned="!video || dragging" :fullscreen="fullscreen"
                    @pointerdown.capture="dragging=true">
      <ElButton text :icon="playing ? VideoPause : VideoPlay" :aria-label="playing ? '暂停' : '播放'" @click="toggle"/>
      <span>{{ clock(seeking ?? time) }}</span>
      <ElSlider class="progress" :model-value="seeking ?? time" :max="duration || 1" :disabled="!duration"
                :step="0.1" aria-label="播放进度" :show-tooltip="false"
                @input="v=>{ if(typeof v==='number') seeking=v; }" @change="seek"/>
      <span>{{ duration ? clock(duration) : '--:--' }}</span>
      <ElButton text :aria-pressed="muted || !volume" @click="toggleMute">{{ muted || !volume ? '取消静音' : '静音' }}</ElButton>
      <ElSlider class="volume" :model-value="muted ? 0 : volume" aria-label="音量" :show-tooltip="false" @input="changeVolume"/>
      <ElButton v-if="video" text aria-label="切换倍速" @click="cycleSpeed">{{ speed }}×</ElButton>
      <ElButton v-if="video" text :icon="FullScreen" :aria-label="fullscreen ? '退出全屏' : '全屏'" @click="toggleScreen"/>
    </PreviewToolbar>
  </div>
</template>

<style scoped>
.media-stage {
  display: grid;
  place-items: center;
  height: 100%;
  background: radial-gradient(ellipse at top, #334968, #141e31 75%);
  color: white;
  font-variant-numeric: tabular-nums;
}
.video { background: #090d14; }
video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
.play { pointer-events: none; filter: drop-shadow(0 2px 8px #0008); }
.cover { width: min(52vh, 70vw, 440px); aspect-ratio: 1; object-fit: contain; margin-bottom: 60px; }
.record {
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: repeating-radial-gradient(#04071144 0 2px, #ffffff0c 3px 4px),
              conic-gradient(#131929, #52627b, #131929 27%, #111725 48%, #536680, #101629 78%, #131929);
  box-shadow: 0 18px 55px #0006, inset 0 0 0 5px #0f1522;
}
.record .el-icon { width: 36%; height: 36%; font-size: min(6vh, 48px); border-radius: 50%; background: #4179cb; }
.el-slider { margin: 0 10px; --el-slider-button-size: 14px; --el-slider-height: 4px; }
.progress { width: clamp(100px, 24vw, 420px); }
.volume { width: 80px; }
.video:has(.dock.hidden:not(:hover)) { cursor: none; }
:global(.preview-dialog:fullscreen > .el-dialog__header) {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  background: var(--el-bg-color);
}
:global(.preview-dialog:fullscreen:has(.dock.hidden:not(:hover)) > .el-dialog__header:not(:hover):not(:focus-within)) {
  visibility: hidden;
}
</style>
