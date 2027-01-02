import {computed, onScopeDispose, ref, shallowRef, watch} from 'vue';
import {previewItem, type PreviewItem} from '../preview/navigation.ts';
import {inspectPreview, previewPath} from '../preview/api.ts';
import {ApiError} from '../api/errors.ts';
import {notify} from '../components/notifications.ts';
import {accessFailure, SharedAccess, type SharedEntry, type SharedNode, type Visit} from './access.ts';

export function useVisit(entry: () => SharedEntry, epoch: () => number, refreshIdentity: () => Promise<void>,
                         currentPreview: () => PreviewItem | undefined, invalidateIdentity: () => void) {
    const visit = shallowRef<Visit>();
    const password = ref(''), challenge = ref(false), failure = ref('');
    const challengeName = ref('');
    const sharerName = computed(() => visit.value?.sharerMaskedName ?? challengeName.value);
    const busy = ref(false), checking = ref('');
    const path = shallowRef<SharedNode[]>([]), rows = shallowRef<SharedNode[]>([]);
    const previous = shallowRef<(string | undefined)[]>([]);
    const next = ref<string | null>(null);
    const writing = ref(false);
    let api: SharedAccess;
    let returningFromLogin = false;
    const refreshing = ref(false);
    let currentCursor: string | undefined;
    let token = '';
    let controller = new AbortController();
    function reset() {
        controller.abort();
        controller = new AbortController();
        currentCursor = undefined;
        visit.value = undefined;
        challengeName.value = token = password.value = failure.value = checking.value = '';
        returningFromLogin = writing.value = busy.value = challenge.value = false;
        path.value = rows.value = [];
        previous.value = [];
        next.value = null;
    }

    function fail(error: unknown) {
        reset();
        failure.value = accessFailure(error);
        // Share requests use a separate client. Propagate account rejection to the app as well.
        if (error instanceof ApiError && error.status === 401) invalidateIdentity();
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

    async function open(previousPath: SharedNode[] = []) {
        if (busy.value || !entry().key) return;
        const {signal} = controller;
        busy.value = true;
        failure.value = '';
        try {
            const result = await (token ? api.exchange(token, challenge.value ? password.value : undefined, signal)
                : api.restore(signal));
            if (signal.aborted) return;
            challengeName.value = token = password.value = '';
            challenge.value = false;
            visit.value = result;
            busy.value = false;
            if (result.root.kind === 'directory') {
                const tail = previousPath[0]?.id === result.root.id ? previousPath.slice(1) : [];
                await browse([result.root, ...tail]);
            }
        } catch (error) {
            if (signal.aborted) return;
            password.value = '';
            if (token && error instanceof ApiError && (error.kind === 'local' ||
                error.status === 403 && ['SHARE_PASSWORD_REQUIRED', 'SHARE_PASSWORD_INVALID'].includes(error.code))) {
                challenge.value = true;
                if (error.code === 'SHARE_PASSWORD_REQUIRED') challengeName.value = error.sharerMaskedName ?? '';
                else notify('访问密码错误，请重新输入。', 'warning');
            } else fail(error);
        } finally {
            if (!signal.aborted) busy.value = false;
        }
    }

    function start(previousPath: SharedNode[] = []) {
        reset();
        const current = entry();
        if (!current.key) {
            failure.value = '分享链接格式不正确，请重新打开完整分享链接。';
            return;
        }
        api = new SharedAccess(current.key, location.origin);
        token = current.takeToken();
        void open(previousPath);
    }

    function previewFile(file: SharedNode, save?: (file: SharedNode) => void) {
        const parent = path.value.at(-1);
        return previewItem<SharedNode>({
            read: (cursor, signal) => api.children(parent!.id, cursor, signal),
            show(page) {
                if (!parent || page.items === rows.value) return;
                rows.value = page.items;
                previous.value = page.previous;
                currentCursor = page.cursor;
                next.value = page.next_cursor;
            },
            action: node => save ? {label: '保存到我的云盘', run: () => save(node)} : undefined,
            download: node => { void download(node); }
        }, {items: parent ? rows.value : [file], cursor: currentCursor, previous: previous.value, next_cursor: next.value}, file);
    }

    function unauthorized() {
        fail(new ApiError('rejected', 401));
    }

    function requestDownload(node: SharedNode) {
        const anchor = document.createElement('a');
        anchor.href = api.content(node.id);
        anchor.download = node.name;
        anchor.referrerPolicy = 'no-referrer';
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
    }

    function downloadFiles(files: SharedNode[]) {
        if (!visit.value || busy.value || checking.value || !files.length ||
            files.some(file => file.kind !== 'file' || !rows.value.includes(file))) return;
        for (const file of files) requestDownload(file);
        notify(`已发起 ${files.length} 个文件的下载请求，请在浏览器中查看；若被阻止，可逐个下载。`);
    }

    async function download(node: SharedNode) {
        if (busy.value || checking.value || node.kind !== 'file' || !visit.value) return;
        const {signal} = controller;
        checking.value = node.id;
        try {
            await api.check(node.id, signal);
            if (signal.aborted) return;
            requestDownload(node);
            notify('下载请求已交给浏览器。');
        } catch (error) {
            if (signal.aborted) return;
            if (error instanceof ApiError && [401, 404].includes(error.status)) fail(error);
            else notify(accessFailure(error), 'warning');
        } finally {
            if (!signal.aborted) checking.value = '';
        }
    }

    watch(entry, () => start(), {immediate: true});
    watch(epoch, () => {
        if (visit.value || busy.value) start(path.value);
    });

    function login() {
        returningFromLogin = true;
        window.open('#/login', '_blank', 'noopener,noreferrer');
    }

    async function revalidate(persisted = false) {
        if (refreshing.value) return;
        refreshing.value = true;
        returningFromLogin = false;
        const {signal} = controller;
        try {
            await refreshIdentity();
            // An account change already restarted this visit with a new controller.
            if (signal.aborted) return;
            const file = currentPreview();
            if (!persisted && file && visit.value) {
                // Recheck the grant and the current file without replacing the player or its page cursor.
                const restored = await api.restore(signal);
                if (signal.aborted) return;
                if (!visit.value || restored.root.id !== visit.value.root.id || restored.viewer !== visit.value.viewer) {
                    start(path.value);
                    return;
                }
                await inspectPreview(previewPath(file.id, entry().key), file.size, signal);
                if (!signal.aborted) visit.value = restored;
            } else if (persisted || (visit.value && !writing.value && !busy.value && !checking.value)) {
                start(path.value);
            }
        } catch (error) {
            if (!signal.aborted && !(error instanceof ApiError && error.status === 415)) fail(error);
        } finally {
            refreshing.value = false;
        }
    }

    const events = new AbortController();
    const options = {signal: events.signal};
    window.addEventListener('pagehide', reset, options);
    window.addEventListener('pageshow', event => { if (event.persisted) void revalidate(true); }, options);
    window.addEventListener('focus', () => {
        if (returningFromLogin && !document.hidden) void revalidate();
    }, options);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) password.value = '';
        else void revalidate();
    }, options);
    onScopeDispose(() => {
        events.abort();
        reset();
    });
    return {visit, previewFile, refreshing, unauthorized, sharerName, path, rows, busy, checking, failure, password, challenge, pagination, open, browse, download, downloadFiles, start, login, writing};
}
