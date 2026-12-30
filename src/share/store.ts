import {computed, onScopeDispose, ref, shallowRef, toRaw} from 'vue';
import {selectionReport, validateSelection} from '../api/batch.ts';
import {ApiError, describeFailure} from '../api/errors.ts';
import {notify} from '../components/notifications.ts';
import type {Change, ShareApi} from './api.ts';
import {states, type Share} from './protocol.ts';

export async function applyChange(api: ShareApi, rows: Share[], page: Share[], action: Change,
                                  batch: boolean, signal: AbortSignal) {
    validateSelection(rows, page);
    const inspect = async (row: Share) => {
        try {
            const current = await api.detail(row.id, signal);
            return '当前状态为' + states[current.state] + '。';
        } catch (error) {
            if (error instanceof ApiError && error.status === 404) return '当前查不到记录，无法确认此前操作是否生效。';
            return '当前状态也未能核实。';
        }
    };
    const label = action === 'delete' ? '删除分享记录' : '撤销分享';
    if (batch) {
        const message = await selectionReport(label, rows, r => r.name, new Map(),
            eligible => api.batch(eligible, action), inspect, signal);
        return {message, type: 'info'} as const;
    }
    const row = rows[0]!;
    try {
        await api.change(row.id, action, signal);
        return {message: action === 'delete' ? '分享记录已删除。' : '分享已撤销。', type: 'success'} as const;
    } catch (error) {
        if (!(error instanceof ApiError) || error.kind !== 'unknown') throw error;
        signal.throwIfAborted();
        return {message: label + '结果未知。' + await inspect(row), type: 'warning'} as const;
    }
}

export function useShares(api: ShareApi) {
    const rows = shallowRef<Share[]>([]);
    const loading = ref(false), writing = ref(false), failed = ref(false);
    const busy = computed(() => loading.value || writing.value);
    const previous = shallowRef<(string | undefined)[]>([]);
    const next = ref<string | null>(null);
    let cursor: string | undefined;
    const lifetime = new AbortController();
    const {signal} = lifetime;
    onScopeDispose(() => lifetime.abort());

    async function load(target: string | undefined, history: (string | undefined)[]) {
        if (busy.value || signal.aborted) return;
        loading.value = true;
        failed.value = false;
        if (target !== cursor) rows.value = [];
        try {
            const result = await api.list(target, signal);
            if (signal.aborted) return;
            rows.value = result.items;
            cursor = target;
            previous.value = history;
            next.value = result.next_cursor;
        } catch (error) {
            if (signal.aborted) return;
            failed.value = true;
            notify(describeFailure(error), 'error');
        } finally {
            loading.value = false;
        }
    }

    const refresh = () => load(cursor, previous.value);
    const first = () => load(undefined, []);
    const pagination = computed(() => ({
        hasPrevious: previous.value.length > 0, hasNext: next.value !== null,
        previousPage: () => void load(previous.value.at(-1), previous.value.slice(0, -1)),
        nextPage: () => { if (next.value) void load(next.value, [...previous.value, cursor]); }
    }));

    async function change(items: Share[], action: Change, batch: boolean) {
        if (busy.value || signal.aborted) return;
        writing.value = true;
        try {
            // Element Plus may wrap individual rows in reactive proxies. Preserve page identity checks.
            const {message, type} = await applyChange(api, items.map(toRaw), rows.value, action, batch, signal);
            if (!signal.aborted) notify(message, type);
        } catch (error) {
            if (!signal.aborted) notify(describeFailure(error), 'error');
        } finally {
            writing.value = false;
            await refresh();
        }
    }
    void first();
    return {rows, pagination, failed, busy, loading, refresh, first, change};
}
