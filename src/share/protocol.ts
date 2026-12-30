import {bool, decimal, id, INT64_MAX, invalid, keys, object, text, timestamp} from '../api/decode.ts';
import {boundedPage, name as nodeName} from '../drive/protocol.ts';
import {ApiError} from '../api/errors.ts';
import {validatePassword} from '../auth/protocol.ts';

export const states = {active: '分享中', revoked: '已撤销', expired: '已过期', restored: '备份恢复后失效'};
export type Share = ReturnType<typeof share>;
export type Link = ReturnType<typeof link>;

export function share(value: unknown) {
    const r = object(value);
    keys(r, ['id', 'client_share_id', 'node_id', 'kind', 'name', 'state', 'password_protected', 'link_available',
        'created_at', 'expires_at', 'invalidated_at', 'access_count', 'download_count']);
    const {kind, state} = r;
    if (kind !== 'file' && kind !== 'directory') return invalid();
    if (state !== 'active' && state !== 'revoked' && state !== 'expired' && state !== 'restored') return invalid();
    if (state === 'restored' && r.link_available) return invalid();
    return {
        id: id(r.id), client_share_id: id(r.client_share_id), node_id: id(r.node_id),
        name: nodeName(r.name), kind, state, password_protected: bool(r.password_protected),
        link_available: bool(r.link_available), created_at: timestamp(r.created_at), expires_at: timestamp(r.expires_at),
        invalidated_at: r.invalidated_at === null ? null : timestamp(r.invalidated_at),
        access_count: decimal(r.access_count, INT64_MAX), download_count: decimal(r.download_count, INT64_MAX)
    } as const;
}

export function checkCursor(cursor: string | null) {
    if (cursor && !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)) invalid();
}

export function shares(value: unknown) {
    const result = boundedPage(value, share);
    checkCursor(result.next_cursor);
    return result;
}

export function shareToken(value: unknown) {
    const token = text(value, 43, 43);
    if (!/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u.test(token)) return invalid();
    return token;
}

export function link(value: unknown) {
    const r = object(value);
    keys(r, ['share', 'token']);
    const info = share(r.share), token = shareToken(r.token);
    if (!info.link_available) return invalid();
    return {share: info, token};
}

export function creation(node: string, days: string, password: string) {
    if (days && (!/^[1-9][0-9]{0,3}$/u.test(days) || Number(days) > 3650)) throw new ApiError('local');
    if (password) validatePassword(password);
    return {client_share_id: crypto.randomUUID(), node_id: id(node),
        ...(days ? {expiration_days: Number(days)} : {}), ...(password ? {password} : {})};
}
