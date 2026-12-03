import type {ShallowRef} from 'vue';
import type {ManagedQuota} from './protocol.ts';
import type {AdminStore} from './store.ts';

export interface AdminPageContext {
    s: ShallowRef<AdminStore>;
    signal: AbortSignal;

    confirm(title: string, message: string, label: string, action: () => Promise<unknown>): void;

    editQuota(title: string, value: ManagedQuota): void;

    isAlive(): boolean;
}
