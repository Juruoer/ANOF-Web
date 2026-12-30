import type {ApiClient} from '../api/client.ts';
import {postBatch, plainSuccess} from '../api/batch.ts';
import {id, invalid} from '../api/decode.ts';
import {ApiError} from '../api/errors.ts';
import {pageQuery} from '../api/pagination.ts';
import {empty} from '../auth/protocol.ts';
import {creation, link, share, shares, type Share} from './protocol.ts';

const root = '/api/v1/shares';
export type Change = 'revoke' | 'delete';

export class ShareApi {
    readonly client: ApiClient;
    constructor(client: ApiClient) {
        this.client = client;
    }

    list(cursor: string | undefined, signal: AbortSignal) {
        return this.client.request(root + '?' + pageQuery(100, cursor), {status: 200, signal, decode: shares});
    }

    detail(key: string, signal: AbortSignal) {
        return this.client.request(root + '/' + id(key), {status: 200, signal, decode: value => {
            const info = share(value);
            return info.id === key ? info : invalid();
        }});
    }

    reveal(row: Share, signal: AbortSignal) {
        if (!row.link_available) throw new ApiError('local');
        return this.client.request(root + '/' + id(row.id) + '/reveal', {
            method: 'POST', status: 200, signal, body: {}, decode: value => {
                const result = link(value);
                if (result.share.id !== row.id || result.share.node_id !== row.node_id ||
                    result.share.client_share_id !== row.client_share_id) return invalid();
                return result;
            }
        });
    }

    async create(node: string, days: string, password: string, signal: AbortSignal) {
        const body = creation(node, days, password);
        const matches = (row: Share) => row.client_share_id === body.client_share_id && row.node_id === node;
        try {
            const result = await this.client.request(root, {
                method: 'POST', status: 201, signal, body, decode: value => {
                    const result = link(value);
                    if (!matches(result.share) || result.share.password_protected !== !!password) return invalid();
                    return result;
                }
            });
            return {...result, password};
        } catch (error) {
            if (!(error instanceof ApiError) || (error.kind !== 'unknown' && error.code !== 'SHARE_KEY_CONFLICT')) throw error;
            signal.throwIfAborted();
            try {
                const page = await this.client.request(root + '?client_share_id=' + body.client_share_id,
                    {status: 200, signal, decode: shares});
                const row = page.items[0];
                if (!row || !matches(row) || page.items.length !== 1 || page.next_cursor) return invalid();
                const result = await this.reveal(row, signal);
                // A key collision cannot confirm the password of an earlier creation.
                return {...result, password: error.code !== 'SHARE_KEY_CONFLICT' && row.password_protected ? password : ''};
            } catch {
                throw new ApiError('unknown');
            }
        }
    }

    change(key: string, action: Change, signal: AbortSignal) {
        const revoke = action === 'revoke';
        return this.client.request(root + '/' + id(key) + (revoke ? '/revoke' : '/history'),
            {method: revoke ? 'POST' : 'DELETE', status: 204, signal, decode: empty});
    }

    batch(rows: Share[], action: Change) {
        return postBatch(this.client, root + '/batch/' + action, 'share_id',
            rows.map(row => ({share_id: row.id})), plainSuccess);
    }
}
