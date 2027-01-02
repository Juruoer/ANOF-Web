import type {ShallowRef} from 'vue';
import type {AdminStore} from './store.ts';

export interface AdminPageContext {
    s: ShallowRef<AdminStore>;
    panel: ShallowRef<{busy: boolean; refresh(): Promise<void>} | null>;
    signal: AbortSignal;

    confirm(title: string, message: string, label: string, action: () => Promise<unknown>): void;

    isAlive(): boolean;
}
