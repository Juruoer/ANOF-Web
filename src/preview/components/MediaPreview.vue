<script lang="ts">
// Keep audio and video preferences only for this page's lifetime.
const sound = {volume: 1, muted: false};
</script>

<script setup lang="ts">
import {onBeforeUnmount, onMounted, ref} from 'vue';
import {ElButton, ElIcon, ElSlider} from 'element-plus';
import 'element-plus/es/components/slider/style/css';
import {FullScreen, Headset, VideoPause, VideoPlay} from '@element-plus/icons-vue';
import {ApiError} from '../../api/errors.ts';
import {notify} from '../../components/notifications.ts';
import type {Preview} from '../api.ts';
import type {PreviewItem} from '../navigation.ts';
import {waitForMedia} from '../mediaRecovery.ts';
import {useCover} from '../useCover.ts';
import PreviewToolbar from './PreviewToolbar.vue';

const props = defineProps<{item: PreviewItem; meta: Preview}>();
const emit = defineEmits<{failed: [cause: unknown]}>();
const video = props.meta.type.startsWith('video/');
const media = ref<HTMLMediaElement>();
const playing = ref(false), muted = ref(sound.muted), volume = ref(Math.round(sound.volume * 100)), speed = ref(1);
const time = ref(0), seeking = ref<number>(), duration = ref(0);
const fullscreen = ref(false), dragging = ref(false);
const {cover, idle, stop, release} = useCover(props.meta, () => emit('failed', new ApiError('rejected', 401)));
const events = new AbortController();
let clickTimer: ReturnType<typeof setTimeout>;
let dialog: HTMLElement;
const budget = {attempt: 0};
const recovering = ref(false);
let seekTimer: ReturnType<typeof setTimeout>;
let resumeAt: number | undefined;
let wantsPlayback = false;
let progressStart = 0;
let generation = 0;

function clock(value: number) {
    const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
    return (value >= 3600 ? pad(value/3600) + ':' : '') + pad(value/60 % 60) + ':' + pad(value % 60);
}
function metadata() {
    const el = media.value!;
    if (!Number.isFinite(el.duration)) return;
    duration.value = el.duration;
    idle(el);
}
function loaded() {
    metadata();
    if (!recovering.value || resumeAt === undefined) return;
    const el = media.value!;
    el.playbackRate = speed.value;
    if (resumeAt > 0) el.currentTime = resumeAt;
    resumeAt = undefined;
    recovering.value = false;
    if (wantsPlayback) void play();
}
function updateTime() {
    const el = media.value!;
    if (recovering.value || el.error) return;
    time.value = el.currentTime;
    if (el.seeking || el.paused) progressStart = 0;
    else if (!progressStart) progressStart = performance.now();
    else if (performance.now() - progressStart >= 5000) budget.attempt = 0;
}
async function failure() {
    const {signal} = events;
    if (signal.aborted || (recovering.value && resumeAt === undefined)) return;
    const el = media.value!;
    const error = el.error;
    if (error?.code === MediaError.MEDIA_ERR_ABORTED) return;
    if (error?.code === MediaError.MEDIA_ERR_DECODE)
        return emit('failed', new ApiError('local', 0, 'MEDIA_UNSUPPORTED'));
    // A native error can mean a refused Range or an unsupported codec. Do not keep
    // reloading a source that never produced metadata after successful admission.
    if (!duration.value && budget.attempt) return emit('failed', error);
    generation++;
    clearTimeout(seekTimer);
    progressStart = 0;
    time.value = seeking.value ?? resumeAt ?? (el.currentTime || time.value);
    seeking.value = resumeAt = undefined;
    recovering.value = true;
    playing.value = wantsPlayback;
    stop();
    try {
        await waitForMedia(props.meta, signal, budget);
        if (signal.aborted) return;
        resumeAt = time.value;
        el.load();
    } catch (cause) {
        if (!signal.aborted) emit('failed', cause);
    }
}
async function play() {
    const el = media.value!;
    const current = generation;
    stop();
    try {
        await el.play();
    } catch (cause) {
        if (events.signal.aborted || current !== generation || (cause instanceof DOMException && cause.name === 'AbortError')) return;
        if (cause instanceof DOMException && cause.name === 'NotAllowedError') {
            wantsPlayback = false;
            notify('浏览器已阻止播放，请点击播放按钮。');
        } else if (!el.error) void failure();
    }
}
function toggle() {
    const el = media.value!;
    wantsPlayback = recovering.value ? !wantsPlayback : el.paused;
    if (recovering.value) playing.value = wantsPlayback;
    else if (wantsPlayback) void play();
    else el.pause();
}
function click() {
    clearTimeout(clickTimer);
    clickTimer = setTimeout(toggle, 230);
}
function seek(value: number | number[]) {
    if (typeof value !== 'number') return;
    clearTimeout(seekTimer);
    seeking.value = value;
    if (recovering.value) {
        if (resumeAt !== undefined) resumeAt = value;
        time.value = value;
        seeking.value = undefined;
        return;
    }
    seekTimer = setTimeout(() => {
        progressStart = 0;
        seeking.value = undefined;
        time.value = value;
        media.value!.currentTime = value;
    }, 200);
}
function rememberSound() {
    const el = media.value;
    if (!el || events.signal.aborted) return;
    sound.volume = el.volume;
    sound.muted = muted.value = el.muted;
    volume.value = Math.round(el.volume * 100);
}
function changeVolume(value: number | number[]) {
    if (typeof value !== 'number' || !media.value) return;
    media.value.volume = value / 100;
    media.value.muted = false;
    rememberSound();
}
function toggleMute() {
    const el = media.value!;
    if (!el.volume) {
        el.volume = 1;
        el.muted = false;
    } else el.muted = !el.muted;
    rememberSound();
}
function cycleSpeed() {
    const rates = [0.5, 0.75, 1, 1.25, 1.5, 2];
    speed.value = rates[(rates.indexOf(speed.value) + 1) % rates.length]!;
    media.value!.playbackRate = speed.value;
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
    // A QuickTime container may carry playable tracks even without a MIME hint from canPlayType.
    if (props.meta.type !== 'video/quicktime' && !el.canPlayType(props.meta.type))
        return emit('failed', new ApiError('local', 0, 'MEDIA_UNSUPPORTED'));
    el.volume = sound.volume;
    el.muted = sound.muted;
    el.src = props.meta.url;
});
onBeforeUnmount(() => {
    events.abort();
    clearTimeout(seekTimer);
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
               @loadedmetadata="loaded" @durationchange="metadata" @suspend="idle(media!)"
               @play="stop(); playing=true; wantsPlayback=true" @pause="playing=recovering ? wantsPlayback : false"
               @ended="wantsPlayback=false" @timeupdate="updateTime"
               @volumechange="rememberSound"
               @error="failure" @click="click" @dblclick="toggleScreen"/>
    <span v-if="recovering" class="recovering" role="status">正在重新连接…</span>
    <ElIcon v-if="video && !playing && !recovering" class="play" :size="70"><VideoPlay/></ElIcon>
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
      <ElButton text :aria-label="muted || !volume ? '取消静音' : '静音'" :title="muted || !volume ? '取消静音' : '静音'"
                :aria-pressed="muted || !volume" @click="toggleMute">
        <ElIcon :size="18" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
               stroke-linecap="round" stroke-linejoin="round">
            <path fill="none" d="M3 9h4l5-4v14l-5-4H3Z"/>
            <path v-if="muted || !volume" d="m16 10 5 5m0-5-5 5"/>
            <path v-else fill="none" d="M16 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12"/>
          </svg>
        </ElIcon>
      </ElButton>
      <ElSlider class="volume" :model-value="muted ? 0 : volume" aria-label="音量" :show-tooltip="false" @input="changeVolume"/>
      <ElButton text aria-label="切换倍速" @click="cycleSpeed">{{ speed }}×</ElButton>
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
.recovering { position: absolute; z-index: 1; pointer-events: none; background: #101828d9; padding: 8px 16px; border-radius: 8px; }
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
</style>
