import type {ApiClient} from '../api/client.ts';
import type {CurrentUser} from '../auth/protocol.ts';
import {TransferApi} from './api.ts';
import {TransferStore} from './store.ts';
import {Records} from './records.ts';
import {hashFile} from './hash.ts';
import {withRecordLock} from './locks.ts';

// 应用持有传输工作；视图只订阅它。暂停不取消远端责任，也不自动恢复。
export class TransferSession {
    #store: TransferStore | null = null;
    private readonly client: ApiClient;
    #binding = '';
    #unsubscribe = () => {
    };
    private readonly pendingChanged: (pending: boolean) => void;

    constructor(client: ApiClient, pendingChanged: (pending: boolean) => void = () => {
    }) {
        this.client = client;
        this.pendingChanged = pendingChanged;
    }

    get(user: CurrentUser): TransferStore {
        const binding = `${this.client.origin}|${user.instance_id}|${user.id}`;
        if (binding !== this.#binding) {
            this.clear();
            this.#binding = binding;
        }
        if (!this.#store) {
            this.#store = new TransferStore(
                new TransferApi(this.client, {
                    origin: this.client.origin,
                    instance_id: user.instance_id,
                    user_id: user.id
                }),
                new Records(), hashFile, withRecordLock);
            this.#unsubscribe = this.#store.subscribe(() => this.pendingChanged(this.pending));
        }
        return this.#store;
    }

    get pending(): boolean {
        return Boolean(this.#store && this.#store.pending);
    }

    pause(): void {
        if (this.#store?.pending) this.#store.pause();
    }

    clear(): void {
        this.#unsubscribe();
        this.#store?.destroy();
        this.#store = null;
        this.pendingChanged(false);
    }
}
