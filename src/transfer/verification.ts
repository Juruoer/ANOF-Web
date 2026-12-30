import type {HashFile} from './hash.ts';

// The timeout covers the whole read sequence, including time waiting for a read slot.
// A transport may ignore abort. Only the winner may pass a result to the caller.
export async function checkResume<T>(parent: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<T> {
    parent.throwIfAborted();
    const deadline = new AbortController();
    const signal = AbortSignal.any([parent, deadline.signal]);
    const timer = setTimeout(() => deadline.abort(Error('服务器响应超时，请重试。')), 10_000);
    let abort: () => void;
    const stopped = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, {once: true});
    });
    try {
        return await Promise.race([stopped, read(signal)]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort!);
    }
}

// One cache per identity. A File is never kept alive by the cache.
type Entry = {key: string; signal: AbortSignal | null; result: Promise<string>};

export class FileDigests {
    #entries = new WeakMap<File, Entry>();

    read(key: string, file: File, hash: HashFile, signal: AbortSignal, progress: (offset: number) => void) {
        signal.throwIfAborted();
        const existing = this.#entries.get(file);
        if (existing?.key === key && !existing.signal?.aborted) return existing.result;
        const result = hash(file, signal, progress);
        const entry: Entry = {key, signal, result};
        this.#entries.set(file, entry);
        void result.then(() => {
            // A later pause must not invalidate an already completed digest.
            if (signal.aborted) this.forget(file, result);
            else entry.signal = null;
        }, () => this.forget(file, result));
        return result;
    }

    // Only an explicitly rejected registration can transfer its verified digest to a fresh key.
    rebind(file: File, previous: string, next: string) {
        const entry = this.#entries.get(file);
        if (entry?.key === previous && entry.signal === null) entry.key = next;
    }

    forget(file: File, result?: Promise<string>) {
        if (!result || this.#entries.get(file)?.result === result) this.#entries.delete(file);
    }
}
