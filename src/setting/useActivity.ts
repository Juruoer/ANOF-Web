import {computed, onScopeDispose, ref, shallowRef, watch} from 'vue';
import type {ApiClient} from '../api/client.ts';
import {ApiError, describeFailure} from '../api/errors.ts';
import {activityQuery, defaultFilters, readActivity, type Activity, type Filters, type Scope} from './activity.ts';

export function useActivity(client: ApiClient, scope: () => Scope) {
    const rows = shallowRef<Activity[]>([]);
    const detail = shallowRef<Activity>();
    const filters = shallowRef(defaultFilters());
    const loading = ref(false), error = ref('');
    const next = ref<string | null>(null);
    const previous = shallowRef<(string | undefined)[]>([]);
    let current: string | undefined;
    let active: AbortController | undefined;
    onScopeDispose(() => active?.abort());

    async function read(cursor?: string, history: (string | undefined)[] = [], retain = false) {
        active?.abort();
        active = new AbortController();
        const {signal} = active;
        const target = scope(), applied = filters.value;
        loading.value = true;
        error.value = '';
        detail.value = undefined;
        if (!retain) rows.value = [];
        previous.value = [];
        next.value = null;
        try {
            let page;
            try {
                page = await readActivity(client, target, applied, cursor, signal);
            } catch (cause) {
                if (signal.aborted || !cursor || !(cause instanceof ApiError && cause.status === 400 &&
                    cause.code === 'INVALID_ARGUMENT')) throw cause;
                cursor = undefined;
                history = [];
                page = await readActivity(client, target, applied, cursor, signal);
            }
            if (signal.aborted) return;
            rows.value = page.items;
            current = cursor;
            previous.value = history;
            next.value = page.next_cursor;
        } catch (cause) {
            if (signal.aborted) return;
            rows.value = [];
            error.value = cause instanceof ApiError && cause.code === 'QUERY_LIMIT_EXCEEDED'
                ? '查询工作量超出限制，请缩小日期范围或增加筛选条件。' : describeFailure(cause);
        } finally {
            if (!signal.aborted) loading.value = false;
        }
    }

    function apply(value: Filters) {
        activityQuery(scope(), value);
        filters.value = {...value};
        return read();
    }
    watch(scope, () => apply(defaultFilters()), {immediate: true, flush: 'sync'});
    const pagination = computed(() => ({
        pageSize: filters.value.limit,
        hasPrevious: previous.value.length > 0,
        hasNext: !!next.value,
        previousPage() {
            if (previous.value.length) void read(previous.value.at(-1), previous.value.slice(0, -1));
        },
        nextPage() {
            if (next.value) void read(next.value, [...previous.value, current]);
        }
    }));
    return {rows, detail, loading, error, pagination, apply, refresh: () => read(undefined, [], true)};
}
