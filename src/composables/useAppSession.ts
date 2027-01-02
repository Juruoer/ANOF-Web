import {computed, onScopeDispose, ref, shallowRef} from 'vue';
import {readSharedEntry, type SharedEntry} from '../share/access.ts';
import {useServerInfo} from '../server/store.ts';
import {ApiClient} from '../api/client.ts';
import {ACCOUNT_DISABLED, IdentityStore, INVALID_CREDENTIALS} from '../auth/store.ts';
import {setProtectedAdmission} from '../auth/protected.ts';
import {DriveApi} from '../drive/api.ts';
import type {Quota} from '../drive/protocol.ts';
import {AdminApi} from '../setting/api.ts';
import {TransferSession} from '../transfer/session.ts';
import type {TransferStore} from '../transfer/store.ts';
import {clearNotifications, notify} from '../components/notifications.ts';
import {adminSection, parseRoute, type Route} from '../router.ts';

export function useAppSession(initial: SharedEntry | null) {
    const server = useServerInfo(location.origin);
    const guest = shallowRef(initial);
    const checkingGuest = ref(false);
    const api = new ApiClient(location.origin);
    const identity = new IdentityStore(api);
    const state = shallowRef(identity.state);
    const blocked = computed(() => state.value.verification !== 'verified' || state.value.busy);
    const route = ref<Route | null>(null);
    const page = shallowRef<{ route: Route | null } | null>(null);
    const quota = shallowRef<Quota | null>(null);
    const drive = shallowRef<DriveApi | null>(null);
    const admin = shallowRef<AdminApi | null>(null);
    const upload = shallowRef<TransferStore | null>(null);
    let quotaKey = '';
    const warn = (event: BeforeUnloadEvent) => {
        event.preventDefault();
        event.returnValue = '';
    };
    const transfers = new TransferSession(api, pending => {
        if (pending) window.addEventListener('beforeunload', warn);
        else window.removeEventListener('beforeunload', warn);
    });

    function update() {
        const previous = state.value;
        const next = identity.state;
        state.value = next;
        if (next.epoch !== previous.epoch) {
            transfers.clear();
            clearNotifications();
            page.value = null;
            quota.value = null;
            drive.value = next.user ? new DriveApi(api, next.user) : null;
            admin.value = next.user?.role === 'administrator' ? new AdminApi(api, next.user) : null;
        }
        if (blocked.value) transfers.pause();
        upload.value = next.user ? transfers.get(next.user) : null;
        if (guest.value) {
            quotaKey = '';
            return;
        }
        if (next.notice && (next.notice !== previous.notice || next.epoch !== previous.epoch)) {
            if (next.verification === 'failed' || next.notice === INVALID_CREDENTIALS || next.notice === ACCOUNT_DISABLED) notify(next.notice, 'error');
            else if (next.notice === '显示名称已更新。') notify(next.notice, 'success');
            else notify(next.notice);
        }
        let target = parseRoute(location.hash);
        const signedOut = next.phase === 'anonymous' && previous.phase === 'authenticated';
        if (signedOut || (next.phase === 'anonymous' && target && target !== 'login' && target !== 'register')) {
            target = 'login';
            history.replaceState(history.state, '', '#/login');
        } else if (next.phase === 'authenticated' && (target === 'login' || target === 'register')) {
            target = 'private/files';
            history.replaceState(history.state, '', '#/private/files');
        }
        route.value = target;
        if (blocked.value || next.phase === 'checking' || next.phase === 'error') return;
        if (!page.value || page.value.route !== target) {
            page.value = {route: target};
            if (target === null) notify('页面不存在。', 'warning');
            else if (adminSection(target) && !admin.value) notify('此入口仅供管理员使用。', 'warning');
        }
        const key = next.epoch + '|' + target;
        if (drive.value && quotaKey !== key) {
            quotaKey = key;
            void drive.value.spaces().then(spaces => {
                if (identity.state.epoch === next.epoch && quotaKey === key && !blocked.value)
                    quota.value = spaces.find(space => space.kind === 'private')!.quota;
            }).catch(() => {
                if (quotaKey === key) quotaKey = '';
            });
        }
    }

    setProtectedAdmission(() => !blocked.value && state.value.phase === 'authenticated');
    const unsubscribe = identity.subscribe(update);
    const events = new AbortController();
    const options = {signal: events.signal};
    window.addEventListener('hashchange', () => {
        const prior = guest.value;
        guest.value = readSharedEntry();
        if (prior || guest.value) clearNotifications();
        if (guest.value) {
            page.value = null;
            if (state.value.phase === 'anonymous' && !state.value.logoutUnconfirmed && !checkingGuest.value) {
                checkingGuest.value = true;
                void identity.refreshAutomatically().finally(() => { checkingGuest.value = false; });
            }
            return;
        }
        if (prior && state.value.logoutUnconfirmed) notify(state.value.notice, 'warning');
        if (prior && (state.value.phase === 'anonymous' || location.hash === '#/login')) {
            void identity.refreshAutomatically();
        }
        update();
    }, options);
    window.addEventListener('pagehide', () => identity.suspend(), options);
    window.addEventListener('pageshow', event => {
        if (event.persisted && !guest.value) void identity.refreshAutomatically();
    }, options);
    document.addEventListener('visibilitychange', () => {
        if (!guest.value && document.visibilityState === 'visible') void identity.refreshAutomatically();
    }, options);
    onScopeDispose(() => {
        events.abort();
        unsubscribe();
        identity.suspend();
        transfers.clear();
        clearNotifications();
        setProtectedAdmission(() => false);
    });
    update();
    void identity.refreshAutomatically();
    return {...server, guest, checkingGuest, identity, state, blocked, route, page, quota, drive, admin, upload};
}
