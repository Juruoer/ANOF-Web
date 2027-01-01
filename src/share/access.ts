import {ApiClient} from '../api/client.ts';
import {decimal, id, invalid, keys, maskedSharerName, object, timestamp} from '../api/decode.ts';
import {ApiError, describeFailure} from '../api/errors.ts';
import {pageQuery} from '../api/pagination.ts';
import {validatePassword} from '../auth/protocol.ts';
import {boundedPage, name as nodeName} from '../drive/protocol.ts';
import {shareToken, checkCursor} from './protocol.ts';

export function readSharedEntry() {
    return sharedEntry(location.hash, clean => history.replaceState(null, '', clean));
}

export function sharedEntry(hash: string, replace: (hash: string) => void) {
    if (!hash.startsWith('#/shared')) return null;
    let key = '', token = '';
    try {
        const parts = hash.slice('#/shared/'.length).split('.');
        if (!hash.startsWith('#/shared/') || parts.length > 2) invalid();
        key = id(parts[0]);
        if (parts.length === 2) token = shareToken(parts[1]);
    } catch {
        key = '';
    }
    const clean = key ? '#/shared/' + key : '#/shared';
    if (clean !== hash) replace(clean);
    return {
        key,
        takeToken() {
            const value = token;
            token = '';
            return value;
        }
    };
}
export type SharedEntry = NonNullable<ReturnType<typeof sharedEntry>>;

export function sharedNode(value: unknown) {
    const raw = object(value);
    keys(raw, ['id', 'name', 'kind', 'size']);
    const {kind, size} = raw;
    if (kind !== 'directory' && kind !== 'file') return invalid();
    if (kind === 'directory' && size !== null) return invalid();
    return {id: id(raw.id), name: nodeName(raw.name), kind,
        size: kind === 'file' ? decimal(size, 1099511627776n) : null} as const;
}
export type SharedNode = ReturnType<typeof sharedNode>;

export function visit(value: unknown, grant = false) {
    const raw = object(value);
    keys(raw, ['root', 'viewer', 'sharer_masked_name', 'expires_at', ...(grant ? ['access_token'] : [])]);
    if (grant && raw.access_token !== null) return invalid();
    const {viewer} = raw;
    if (viewer !== 'anonymous' && viewer !== 'member') return invalid();
    return {viewer, sharerMaskedName: maskedSharerName(raw.sharer_masked_name),
        root: sharedNode(raw.root), expires: timestamp(raw.expires_at)} as const;
}
export type Visit = ReturnType<typeof visit>;

export class SharedAccess {
    readonly root: string;
    readonly client: ApiClient;
    constructor(key: string, origin: string, fetcher: typeof fetch = fetch) {
        this.root = '/api/v1/shared/' + id(key);
        // POST needs a non-null Origin. Never send a path or fragment as referrer.
        this.client = new ApiClient(origin, (path, options) => fetcher(path, {
            ...options, referrerPolicy: options?.method === 'POST' ? 'origin' : 'no-referrer'
        }));
    }

    exchange(token: string, password: string | undefined, signal: AbortSignal) {
        if (password !== undefined) validatePassword(password);
        return this.client.request(this.root + '/access', {
            method: 'POST', status: 200, signal,
            body: {token: shareToken(token), mode: 'cookie', ...(password === undefined ? {} : {password})},
            decode: value => visit(value, true)
        });
    }

    restore(signal: AbortSignal) {
        return this.client.request(this.root, {status: 200, signal, decode: value => visit(value)});
    }

    children(parent: string, cursor: string | undefined, signal: AbortSignal) {
        return this.client.request(this.root + '/nodes/' + id(parent) + '/children?' + pageQuery(100, cursor), {
            status: 200, signal, decode: value => {
                const result = boundedPage(value, sharedNode);
                checkCursor(result.next_cursor);
                if (result.items.some(item => item.id === parent)) return invalid();
                return result;
            }
        });
    }

    content(node: string) {
        return this.root + '/nodes/' + id(node) + '/content';
    }

    check(node: string, signal: AbortSignal) {
        return this.client.request(this.content(node), {method: 'HEAD', status: 200, signal, decode: () => undefined});
    }
}

export function accessFailure(error: unknown) {
    if (!(error instanceof ApiError)) return describeFailure(error);
    if (error.status === 401) return '账户会话已失效，请先重新登录，再打开完整分享链接。';
    if (error.status === 404) return '访问凭据已失效、分享不可用或项目已移出分享范围。请重新打开完整分享链接。';
    if (error.code === 'SESSION_LIMIT_REACHED') return '分享访问会话已满，请稍后再打开完整分享链接。';
    if (error.code === 'RATE_LIMITED') return '访问过于频繁，请稍后再打开完整分享链接。';
    if (error.status === 429) return '下载并发已满，请稍后重试。';
    if (error.status === 503) return '服务暂不可用，请稍后重试。';
    return describeFailure(error);
}
