import {ref, shallowRef} from 'vue';
import {ApiError, describeFailure} from '../api/errors.ts';
import type {AdminApi} from './api.ts';

type Filter = 'PROCESSING' | 'BLOCKED';
export type TaskRow = Awaited<ReturnType<AdminApi['deletions']>>['items'][number] & {id: string};

export function useDeletionTasks(api: Pick<AdminApi, 'deletions'>) {
    const filter = ref<Filter>('PROCESSING');
    const rows = shallowRef<TaskRow[]>([]);
    const loading = ref(false), error = ref('');
    const next = ref<string | null>(null);
    const previous = shallowRef<(string | undefined)[]>([]);
    let current: string | undefined;
    let active: AbortController | undefined;

    function cancel() {
        active?.abort();
    }

    async function read(cursor?: string, history: (string | undefined)[] = [], retain = false) {
        cancel();
        const controller = new AbortController();
        active = controller;
        const state = filter.value;
        loading.value = true;
        error.value = '';
        if (!retain) rows.value = [];
        next.value = null;
        previous.value = [];
        try {
            let page;
            try {
                page = await api.deletions(state, cursor, controller.signal);
            } catch (cause) {
                if (controller.signal.aborted || !cursor || !(cause instanceof ApiError && cause.status === 400)) throw cause;
                cursor = undefined;
                history = [];
                page = await api.deletions(state, cursor, controller.signal);
            }
            if (controller.signal.aborted) return;
            rows.value = page.items.map(task => ({...task, id: task.user_id}));
            next.value = page.next_cursor;
            current = cursor;
            previous.value = history;
        } catch (cause) {
            if (!controller.signal.aborted) {
                rows.value = [];
                error.value = describeFailure(cause);
            }
        } finally {
            if (active === controller) loading.value = false;
        }
    }

    function nextPage() {
        if (next.value) return read(next.value, [...previous.value.slice(-3), current]);
    }

    function previousPage() {
        if (previous.value.length) return read(previous.value.at(-1), previous.value.slice(0, -1));
    }

    return {filter, loading, error, rows, next, previous, refresh: () => read(), reload: () => read(undefined, [], true), nextPage, previousPage, cancel};
}
