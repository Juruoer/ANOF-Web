import {computed, onScopeDispose, ref, shallowRef, watch} from 'vue';
import {ApiError} from '../api/errors.ts';
import {notify} from '../components/notifications.ts';
import {accessFailure, SharedAccess, type SharedEntry, type SharedNode, type Visit} from './access.ts';

export function useVisit(entry: () => SharedEntry, epoch: () => number) {
    const visit = shallowRef<Visit>();
    const password = ref(''), challenge = ref(false), failure = ref('');
    const busy = ref(false), checking = ref('');
    const path = shallowRef<SharedNode[]>([]), rows = shallowRef<SharedNode[]>([]);
    const previous = shallowRef<(string | undefined)[]>([]);
    const next = ref<string | null>(null);
    let api: SharedAccess;
    let currentCursor: string | undefined;
    let token = '';
    let controller = new AbortController();
    function reset() {
        controller.abort();
        controller = new AbortController();
        currentCursor = undefined;
        visit.value = undefined;
        token = password.value = failure.value = checking.value = '';
        busy.value = challenge.value = false;
        path.value = rows.value = [];
        previous.value = [];
        next.value = null;
    }

    function fail(error: unknown) {
        reset();
        failure.value = accessFailure(error);
    }

    async function browse(target: SharedNode[], cursor?: string, history: (string | undefined)[] = []) {
        if (busy.value || checking.value || !visit.value) return;
        const {signal} = controller;
        busy.value = true;
        path.value = target;
        rows.value = [];
        next.value = null;
        previous.value = [];
        try {
            const page = await api.children(target.at(-1)!.id, cursor, signal);
            if (signal.aborted) return;
            rows.value = page.items;
            currentCursor = cursor;
            previous.value = history;
            next.value = page.next_cursor;
        } catch (error) {
            if (!signal.aborted) fail(error);
        } finally {
            if (!signal.aborted) busy.value = false;
        }
    }

    const pagination = computed(() => ({
        hasNext: !!next.value, hasPrevious: previous.value.length > 0,
        nextPage() {
            if (next.value) void browse(path.value, next.value, [...previous.value, currentCursor]);
        },
        previousPage() {
            if (previous.value.length) void browse(path.value, previous.value.at(-1), previous.value.slice(0, -1));
        }
    }));

    async function open() {
        if (busy.value || !entry().key) return;
        const {signal} = controller;
        busy.value = true;
        failure.value = '';
        try {
            const result = await (token ? api.exchange(token, challenge.value ? password.value : undefined, signal)
                : api.restore(signal));
            if (signal.aborted) return;
            token = password.value = '';
            challenge.value = false;
            visit.value = result;
            busy.value = false;
            if (result.root.kind === 'directory') await browse([result.root]);
        } catch (error) {
            if (signal.aborted) return;
            password.value = '';
            if (token && error instanceof ApiError && (error.kind === 'local' ||
                error.status === 403 && ['SHARE_PASSWORD_REQUIRED', 'SHARE_PASSWORD_INVALID'].includes(error.code))) {
                challenge.value = true;
                if (error.code !== 'SHARE_PASSWORD_REQUIRED') notify('访问密码错误，请重新输入。', 'warning');
            } else fail(error);
        } finally {
            if (!signal.aborted) busy.value = false;
        }
    }

    function start() {
        reset();
        const current = entry();
        if (!current.key) {
            failure.value = '分享链接格式不正确，请重新打开完整分享链接。';
            return;
        }
        api = new SharedAccess(current.key, location.origin);
        token = current.takeToken();
        void open();
    }

    async function download(node: SharedNode) {
        if (busy.value || checking.value || node.kind !== 'file' || !visit.value) return;
        const {signal} = controller;
        checking.value = node.id;
        try {
            await api.check(node.id, signal);
            if (signal.aborted) return;
            const anchor = document.createElement('a');
            anchor.href = api.content(node.id);
            anchor.download = node.name;
            anchor.referrerPolicy = 'no-referrer';
            document.body.append(anchor);
            anchor.click();
            anchor.remove();
            notify('下载请求已交给浏览器。');
        } catch (error) {
            if (signal.aborted) return;
            if (error instanceof ApiError && [401, 404].includes(error.status)) fail(error);
            else notify(accessFailure(error), 'warning');
        } finally {
            if (!signal.aborted) checking.value = '';
        }
    }

    watch([entry, epoch], start, {immediate: true});
    const events = new AbortController();
    const options = {signal: events.signal};
    window.addEventListener('pagehide', reset, options);
    window.addEventListener('pageshow', event => { if (event.persisted) start(); }, options);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) password.value = '';
        else if (visit.value && !busy.value && !checking.value) start();
    }, options);
    onScopeDispose(() => {
        events.abort();
        reset();
    });
    return {visit, path, rows, busy, checking, failure, password, challenge, pagination, open, browse, download, start};
}
