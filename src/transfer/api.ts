import {ApiError} from '../api/errors.ts';
import {myCapacity, myConcurrency, rates} from '../setting/policies.ts';
import type {ApiClient, RequestOptions} from '../api/client.ts';
import {id, invalid, keys, object, timestamp} from '../api/decode.ts';
import {boundedPage} from '../drive/protocol.ts';
import {DEFAULT_PAGE_SIZE, pageQuery, sortQuery, type Sort} from '../api/pagination.ts';
import {empty} from '../auth/protocol.ts';
import {bindUpload, head, size, upload} from './protocol.ts';
import type {Binding, RecordValue, Upload} from './protocol.ts';
// PATCH 覆盖服务端 body 300 秒 + response 60 秒及 15 秒传输余量；控制/读取不无限等待。
export const PATCH_TIMEOUT = 375_000;

export class TransferApi {
    readonly client: ApiClient;
    readonly binding: Binding;

    constructor(client: ApiClient, binding: Binding) {
        if (binding.origin !== client.origin) invalid();
        id(binding.instance_id);
        id(binding.user_id);
        this.client = client;
        this.binding = binding;
    }

    capacity(signal: AbortSignal) {
        return myCapacity(this.client, signal);
    }

    async policy(signal: AbortSignal) {
        const {instance_id, user_id} = this.binding;
        const concurrency = await myConcurrency(this.client, instance_id, user_id, 'upload', signal);
        const speed = await this.client.request('/api/v1/users/me/transfer-rates', {
            status: 200, signal, decode: (v, h) => rates(v, h, instance_id, user_id)
        });
        return {limit: concurrency.effective, rate: speed.effective.upload_kib_s};
    }

    // Serialize short control writes. PATCH bodies have independent admission.
    #writes = Promise.resolve();
    #write<T>(path: string, options: RequestOptions<T>): Promise<T> {
        const result = this.#writes.then(() => this.client.request(path, options));
        this.#writes = result.then(() => {}, () => {});
        return result;
    }

    // Reserve control slots for admission, identity checks and foreground reads.
    #reads = 0;
    #waiting: (() => void)[] = [];
    async #read<T>(path: string, options: RequestOptions<T>): Promise<T> {
        if (this.#reads >= 2) {
            const signal = options.signal;
            signal?.throwIfAborted();
            await new Promise<void>((resolve, reject) => {
                const grant = () => {
                    signal?.removeEventListener('abort', cancel);
                    resolve();
                };
                const cancel = () => {
                    this.#waiting = this.#waiting.filter(entry => entry !== grant);
                    reject(new ApiError('cancelled'));
                };
                this.#waiting.push(grant);
                signal?.addEventListener('abort', cancel, {once: true});
            });
        } else this.#reads++;
        try {
            return await this.client.request(path, options);
        } finally {
            const next = this.#waiting.shift();
            if (next) next();
            else this.#reads--;
        }
    }

    #decode(value: unknown): Upload {
        const u = upload(value);
        if (u.instance_id !== this.binding.instance_id) invalid();
        return u;
    }

    list(cursor?: string, signal?: AbortSignal, clientId?: string, sort?: Sort) {
        if (clientId && (cursor || sort)) invalid();
        return this.client.request(`/api/v1/uploads?${pageQuery(DEFAULT_PAGE_SIZE, cursor)}${clientId ? `&client_upload_id=${id(clientId)}` : sortQuery('uploads', sort)}`, {
            status: 200, ...(signal ? {signal} : {}), decode: v => {
                const p = boundedPage(v, x => this.#decode(x));
                if (clientId && (p.items.length > 1 || p.next_cursor || p.items.some(u => u.client_upload_id !== clientId))) invalid();
                return p;
            }
        });
    }

    get(uploadId: string, signal: AbortSignal) {
        return this.#read(`/api/v1/uploads/${id(uploadId)}`, {
            status: 200,
            signal,
            decode: v => {
                const u = this.#decode(v);
                if (u.id !== uploadId) invalid();
                return u;
            }
        });
    }

    head(uploadId: string, signal: AbortSignal) {
        return this.#read(`/api/v1/uploads/${id(uploadId)}`, {
            method: 'HEAD',
            status: 200,
            signal,
            decode: (_v, h) => head(h)
        });
    }

    create(r: RecordValue, signal: AbortSignal) {
        return this.#write('/api/v1/uploads', {
            method: 'POST', status: [200, 201, 202], signal,
            body: {
                client_upload_id: r.client_upload_id,
                space_id: r.space_id,
                parent_id: r.parent_id,
                name: r.name,
                length: r.size,
                sha256: r.sha256
            }, decode: (v, _h, status) => {
                const u = this.#decode(v);
                bindUpload(u, r);
                if (u.original_parent_id !== r.parent_id || u.original_name !== r.name || (status === 201 && u.state !== 'OPEN') || (status === 202 && u.state !== 'CREATING') || (status === 200 && u.state === 'CREATING')) invalid();
                return u;
            }
        });
    }

    patch(u: Upload, body: Blob, signal: AbortSignal) {
        const expected = (BigInt(u.offset) + BigInt(body.size)).toString();
        if (body.size > u.max_patch_bytes || BigInt(expected) > BigInt(u.length)) invalid();
        return this.client.request(`/api/v1/uploads/${u.id}`, {
            method: 'PATCH',
            rawBody: body,
            uploadOffset: u.offset,
            status: 204,
            timeoutMs: PATCH_TIMEOUT,
            signal,
            decode: (_v, h) => {
                const offset = size(h.get('Upload-Offset'));
                if (offset !== expected) invalid();
                return offset;
            }
        });
    }

    complete(u: Upload, signal: AbortSignal, target?: { parent_id: string; name: string }) {
        return this.#write(`/api/v1/uploads/${u.id}/complete`, {
            method: 'POST',
            status: [200, 202],
            signal,
            body: target ?? {},
            decode: (v, _h, status) => {
                const next = this.#decode(v);
                if (next.id !== u.id || next.client_upload_id !== u.client_upload_id || next.length !== u.length || next.space_id !== u.space_id || next.expected_sha256 !== u.expected_sha256 || next.created_at !== u.created_at || next.parent_id !== (target?.parent_id ?? u.parent_id) || next.name !== (target?.name ?? u.name) || (status === 200) !== (next.state === 'COMPLETED') || !['VERIFYING', 'READY', 'COMMITTING', 'COMPLETED'].includes(next.state)) invalid();
                return next;
            }
        });
    }

    hide(uploadId: string, signal: AbortSignal) {
        return this.#write(`/api/v1/uploads/${id(uploadId)}/history`, {
            method: 'PUT', status: 200, signal, body: {hidden: true}, decode: v => {
                const r = object(v);
                keys(r, ['id', 'hidden_at']);
                if (id(r.id) !== uploadId) invalid();
                return {id: uploadId, hidden_at: timestamp(r.hidden_at)};
            }
        });
    }

    cancel(uploadId: string, signal: AbortSignal) {
        return this.#write(`/api/v1/uploads/${id(uploadId)}`, {
            method: 'DELETE',
            status: 204,
            signal,
            decode: empty
        });
    }
}
