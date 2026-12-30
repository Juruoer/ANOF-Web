import {computed, effectScope, onScopeDispose, shallowRef, triggerRef, watch} from 'vue';
import type {DriveOperation} from '../components/drive/DriveOperationDialog.vue';
import {notify} from '../components/notifications.ts';
import {describeFailure} from '../api/errors.ts';
import {navigate} from '../router.ts';
import {DriveStore} from './store.ts';
import type {DriveApi} from './api.ts';
import type {Node} from './protocol.ts';

type Section = { kind: 'private' | 'public'; trash: boolean };

function createDrivePage(api: DriveApi, section: () => Section | null) {
    const uploadTarget = shallowRef<Node | null>(null);
    const operation = shallowRef<DriveOperation | null>(null);
    const store = new DriveStore(api);
    const s = shallowRef(store);
    watch(() => s.value.loading || s.value.writing ? '' : s.value.notice, message => {
        if (message) notify(message, store.error ? 'error' : 'info');
    }, {flush: 'sync'});
    store.onChange = () => triggerRef(s);
    const navigation = new AbortController();
    onScopeDispose(() => {
        navigation.abort();
        store.destroy();
    });

    const opening = shallowRef(false), failed = shallowRef(false);
    let selection = 0;
    let openedByCopy: string | undefined;

    async function openSpace(kind: 'private' | 'public', trash: boolean, query?: string) {
        const token = ++selection;
        opening.value = true;
        failed.value = false;
        try {
            const spaces = store.spaces.length ? store.spaces : await store.api.spaces(navigation.signal);
            if (token !== selection || navigation.signal.aborted) return;
            const space = spaces.find(item => item.kind === kind);
            if (!space) throw Error('空间不可用。');
            if (query !== undefined) await store.go({kind: 'search', space: space.id, query});
            else if (trash) await store.go({kind: 'trash', space: space.id});
            else await store.go({kind: 'directory', space: space.id, node: space.root_node_id});
        } catch (error) {
            if (token === selection && !navigation.signal.aborted) {
                failed.value = true;
                notify(describeFailure(error), 'error');
            }
        } finally {
            if (token === selection) opening.value = false;
        }
    }

    let pendingSection = true;
    watch([section, () => s.value.writing], ([current, writing], previous) => {
        if (!current) return;
        const {kind, trash} = current;
        if (current !== previous[0]) {
            pendingSection = true;
            uploadTarget.value = null;
            operation.value = null;
        }
        if (writing || !pendingSection) return;
        pendingSection = false;
        const alreadyOpen = !trash && openedByCopy === kind;
        openedByCopy = undefined;
        if (!alreadyOpen) void openSpace(kind, trash);
    }, {immediate: true});

    const space = computed(() => s.value.spaces.find(space => 'space' in s.value.route && space.id === s.value.route.space));
    const loading = computed(() => opening.value || s.value.loading && !s.value.refreshing);
    const busy = computed(() => opening.value || s.value.loading || s.value.writing);
    const error = computed(() => !opening.value && (failed.value || s.value.error));

    function refresh() {
        const current = section();
        if (current) return failed.value || store.route.kind === 'spaces' ? openSpace(current.kind, current.trash) : store.refresh();
    }

    function confirm(title: string, message: string, label: string, action: () => Promise<unknown>) {
        operation.value = {title, message, label, action};
    }

    function afterCopy(origin: string) {
        if (!navigation.signal.aborted && location.hash === origin && store.route.kind === 'directory') {
            const destination = store.spaces.find(item => item.id === store.directory?.space_id);
            if (destination && destination.kind !== section()?.kind) {
                openedByCopy = destination.kind;
                navigate(`${destination.kind}/files`);
            }
        }
    }

    function showOperation(value: DriveOperation) {
        operation.value = value;
    }

    function upload(node: Node) {
        uploadTarget.value = node;
    }

    return {
        s,
        space,
        busy,
        loading,
        error,
        refresh,
        openSpace,
        confirm,
        operation,
        showOperation,
        upload,
        uploadTarget,
        afterCopy
    };
}

export type DrivePageContext = ReturnType<typeof createDrivePage>;

export function useDrivePages(api: () => DriveApi | null, section: () => Section | null) {
    const page = shallowRef<DrivePageContext>();
    watch(() => section() && api(), (activeApi, _, cleanup) => {
        page.value = undefined;
        if (!activeApi) return;
        const scope = effectScope();
        page.value = scope.run(() => createDrivePage(activeApi, section));
        cleanup(() => scope.stop());
    }, {immediate: true});
    return page;
}
