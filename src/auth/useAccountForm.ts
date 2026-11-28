import {onBeforeUnmount, ref, shallowReactive, shallowRef} from 'vue';
import {describeFailure} from '../api/errors.ts';
import {notify} from '../components/notifications.ts';
import type {IdentityStore} from './store.ts';

export function useAccountForm<K extends string>(store: IdentityStore, initial: Record<K, string>, secrets: NoInfer<K>[]) {
    const values: Record<K, string> = shallowReactive(initial);
    const state = shallowRef(store.state);
    const busy = ref(false);
    const unsubscribe = store.subscribe(() => {
        state.value = store.state;
    });
    const clear = () => {
        for (const key of secrets) values[key] = '';
    };
    onBeforeUnmount(() => {
        unsubscribe();
        clear();
    });

    async function submit(validate: () => string[], action: (data: Record<K, string>) => Promise<void>) {
        if (busy.value || state.value.busy || state.value.verification !== 'verified') return;
        const errors = validate();
        if (errors.length) {
            notify(['请检查以下内容', ...errors].join('\n'), 'error');
            return;
        }
        busy.value = true;
        const submitted = {...values};
        clear();
        try {
            await action(submitted);
        } catch (error) {
            notify(describeFailure(error), 'error');
        } finally {
            for (const key of secrets) submitted[key] = '';
            clear();
            busy.value = false;
        }
    }

    return {values, state, busy, submit};
}
