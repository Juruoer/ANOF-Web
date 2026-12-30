import {onScopeDispose} from 'vue';

// No disclosure survives its dialog, a hidden document or a page restored from cache.
export function useDisclosure(close: () => void) {
    const controller = new AbortController();
    const {signal} = controller;
    let timer: ReturnType<typeof setTimeout>;
    function dispose() {
        clearTimeout(timer);
        controller.abort();
    }
    function dismiss() {
        if (signal.aborted) return;
        dispose();
        close();
    }
    function renew() {
        clearTimeout(timer);
        timer = setTimeout(dismiss, 120000);
    }
    document.addEventListener('visibilitychange', () => {
        if (document.hidden || document.visibilityState === 'hidden') dismiss();
    }, {signal});
    window.addEventListener('pagehide', dismiss, {signal});
    onScopeDispose(dispose);
    renew();
    return {signal, dismiss, renew};
}
