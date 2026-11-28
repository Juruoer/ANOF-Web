import type {ShallowRef} from 'vue';
import type {User} from '../auth/protocol.ts';
import type {AdminStore} from './store.ts';

export interface AdminPageContext {
    s: ShallowRef<AdminStore>;

    confirm(title: string, message: string, label: string, action: () => Promise<unknown>): void;

    openQuota(user: User, contribution?: boolean): Promise<void>;

    isAlive(): boolean;
}
