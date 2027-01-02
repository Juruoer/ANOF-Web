import {bool, id, invalid, keys, object, text, timestamp} from '../api/decode.ts';
import type {ApiClient} from '../api/client.ts';
import {empty} from '../auth/protocol.ts';

const path = '/api/v1/auth/sessions';
const platforms = {android: 'Android', ios: 'iOS', windows: 'Windows', macos: 'macOS', linux: 'Linux'};

export function loginSource(raw: Record<string, unknown>) {
    const name = raw.client_name === null ? null : text(raw.client_name, 64, 1);
    if (name && /\p{Cc}/u.test(name)) return invalid();
    const platform = raw.platform;
    if (platform !== null && (typeof platform !== 'string' || !Object.hasOwn(platforms, platform))) return invalid();
    const ip = text(raw.source_ip, 45, 2);
    if (ip.includes(':')) {
        if (!/^[a-fA-F0-9:.]+$/u.test(ip) || !URL.canParse('https://[' + ip + ']/')) return invalid();
    } else if (ip.split('.').length !== 4 || ip.split('.').some(part =>
        !/^(0|[1-9]\d{0,2})$/u.test(part) || Number(part) > 255)) return invalid();
    return {name, ip, platform: platform === null ? null : platforms[platform as keyof typeof platforms]};
}

function session(value: unknown) {
    const raw = object(value);
    keys(raw, ['session_id', 'credential_mode', 'created_at', 'expires_at', 'current', 'source_ip', 'client_name', 'platform']);
    const mode = raw.credential_mode;
    const created = timestamp(raw.created_at), expires = timestamp(raw.expires_at);
    const current = bool(raw.current);
    if (expires <= created || (mode !== 'cookie' && mode !== 'bearer') || (current && mode !== 'cookie')) return invalid();
    return {id: id(raw.session_id), current, created, expires, mode, ...loginSource(raw)};
}

export type Session = ReturnType<typeof session>;

export function activeSessions(value: unknown) {
    const raw = object(value);
    keys(raw, ['items', 'max_active_sessions']);
    const limit = raw.max_active_sessions;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 128 ||
        !Array.isArray(raw.items) || !raw.items.length || raw.items.length > 128) return invalid();
    const items = raw.items.map(session);
    if (items.filter(row => row.current).length !== 1 || new Set(items.map(row => row.id)).size !== items.length)
        return invalid();
    return {items, limit};
}

export function listSessions(client: ApiClient, signal: AbortSignal) {
    return client.request(path, {status: 200, signal, decode: activeSessions});
}

export function revokeSession(client: ApiClient, target: Session | 'others') {
    if (target === 'others')
        return client.request(path + '/revoke-others', {method: 'POST', status: 204, decode: empty});
    if (target.current) return invalid();
    return client.request(path + '/' + id(target.id), {method: 'DELETE', status: 204, decode: empty});
}
