import {onBeforeUnmount, ref} from 'vue';
import {coverPrefix, type Preview} from './api.ts';
import {ApiError} from '../api/errors.ts';

export function useCover(meta: Preview, unauthorized: () => void) {
    const cover = ref('');
    const controller = new AbortController();
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let attempted = false;

    function stop() {
        clearTimeout(timer);
        controller.abort();
        worker?.terminate();
        worker = undefined;
    }
    function release() {
        if (cover.value) URL.revokeObjectURL(cover.value);
        cover.value = '';
    }
    async function extract() {
        attempted = true;
        timer = setTimeout(stop, 3000);
        try {
            const bytes = await coverPrefix(meta, controller.signal);
            if (!bytes || controller.signal.aborted) return stop();
            worker = new Worker(new URL('./cover.worker.ts', import.meta.url), {type: 'module'});
            worker.onmessage = ({data}: MessageEvent<Blob | null>) => {
                if (!controller.signal.aborted && data) cover.value = URL.createObjectURL(data);
                stop();
            };
            worker.onerror = stop;
            worker.postMessage(new Blob([bytes]));
        } catch (error) {
            if (!controller.signal.aborted && error instanceof ApiError && error.status === 401) unauthorized();
            stop();
        }
    }
    function idle(element: HTMLMediaElement) {
        if (attempted || controller.signal.aborted || !meta.type.startsWith('audio/')) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
            if (element.paused && element.networkState === element.NETWORK_IDLE && element.readyState >= 1) void extract();
        }, 200);
    }
    onBeforeUnmount(() => {
        stop();
        release();
    });
    return {cover, idle, stop, release};
}
