import type {ShallowRef} from 'vue';
import type {AdminStore} from './store.ts';

export interface AdminPageContext {
    s: ShallowRef<AdminStore>;
    signal: AbortSignal;

    confirm(title: string, message: string, label: string, action: () => Promise<unknown>): void;

    isAlive(): boolean;
}
