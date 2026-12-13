import {ApiError} from '../api/errors.ts';
import type {Publication} from '../transfer/store.ts';
import type {DriveStore} from './store.ts';

async function affectsDirectory(store: DriveStore, parent: string, signal: AbortSignal): Promise<boolean> {
    const current = store.directory;
    if (!current) return false;
    if (!current.parent_id) return true;
    const visited = new Set<string>();
    for (let depth = 0; depth <= 128; depth++) {
        signal.throwIfAborted();
        if (parent === current.id || store.nodes.some(n => n.kind === 'directory' && n.id === parent)) return true;
        if (visited.has(parent) || store.ancestors.some(n => n.id === parent)) return false;
        visited.add(parent);
        const node = await store.api.node(parent, signal);
        if (node.space_id !== current.space_id || node.kind !== 'directory' || !node.parent_id) return false;
        parent = node.parent_id;
    }
    return false;
}

// One instance per authenticated file view. Coalesce before walking paths and
// leave arrivals during a request in the next batch.
export function publicationRefresh(store: DriveStore, failed: () => void) {
    const controller = new AbortController();
    const {signal} = controller;
    const pending = new Set<string>();
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let next = 0;
    let firstPage = false;

    function schedule() {
        if (signal.aborted || running || timer !== undefined || (!pending.size && !firstPage) || store.loading || store.writing) return;
        // Wall-clock corrections must not extend or skip the throttle window.
        timer = setTimeout(run, Math.max(0, Math.ceil(next - performance.now())));
    }

    async function run() {
        timer = undefined;
        if (signal.aborted || store.loading || store.writing) return;
        running = true;
        const batch = [...pending];
        pending.clear();
        const reset = firstPage;
        firstPage = false;
        try {
            let relevant = reset || store.route.kind === 'search';
            for (const parent of batch) {
                if (relevant) break;
                try {
                    relevant = await affectsDirectory(store, parent, signal);
                } catch (error) {
                    if (signal.aborted) return;
                    if (!(error instanceof ApiError && error.status === 404)) failed();
                }
            }
            if (!relevant || signal.aborted) return;
            if (store.loading || store.writing) {
                for (const parent of batch) pending.add(parent);
                firstPage = reset;
                return;
            }
            next = performance.now() + 1000;
            await store.refreshPublished(signal, reset);
        } catch (error) {
            if (signal.aborted) return;
            if (!reset && store.cursor && error instanceof ApiError && error.status === 400 && error.code === 'INVALID_ARGUMENT')
                firstPage = true;
            else failed();
        } finally {
            running = false;
            schedule();
        }
    }

    function published(event: Publication) {
        const {route, api} = store;
        if (signal.aborted || event.origin !== api.client.origin || event.instance_id !== api.user.instance_id ||
            event.user_id !== api.user.id || (route.kind !== 'directory' && route.kind !== 'search') ||
            route.space !== event.space_id) return;
        pending.add(event.parent_id);
        schedule();
    }

    function dispose() {
        controller.abort();
        clearTimeout(timer);
        pending.clear();
    }

    return {published, schedule, dispose};
}
