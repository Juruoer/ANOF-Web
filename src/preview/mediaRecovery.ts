import {ApiError} from '../api/errors.ts';
import {probeMedia, type Preview} from './api.ts';

// Keep the same budget across reloads until playback actually makes progress.
export const retryDelays = [750, 1500, 3000, 6000, 12000, 12000] as const;

export function recoverable(error: unknown) {
    if (error instanceof ApiError) return error.status === 429 || error.status === 503;
    return error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError');
}

export async function waitForMedia(meta: Preview, signal: AbortSignal, budget: {attempt: number}) {
    for (;;) {
        const delay = retryDelays[budget.attempt++];
        if (!delay) throw new ApiError('transport');
        signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
            const abort = () => { clearTimeout(timer); reject(signal.reason); };
            const timer = setTimeout(() => {
                signal.removeEventListener('abort', abort);
                resolve();
            }, delay * (0.9 + Math.random() * 0.2));
            signal.addEventListener('abort', abort, {once: true});
        });
        try {
            await probeMedia(meta, signal);
            signal.throwIfAborted();
            return;
        } catch (error) {
            if (signal.aborted || !recoverable(error) || budget.attempt >= retryDelays.length) throw error;
        }
    }
}
