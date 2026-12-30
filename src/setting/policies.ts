import type {ApiClient} from '../api/client.ts';
import {decimal, id, INT64_MAX, invalid, keys, object, text} from '../api/decode.ts';
import {integer} from './protocol.ts';

export type Direction = 'upload' | 'download';
export type Rates = {upload_kib_s: number | null; download_kib_s: number | null};

function tagParts(headers: Headers, prefix: string, count: number) {
    const tag = text(headers.get('etag'), 160);
    if (!tag.startsWith('"' + prefix + '.') || !tag.endsWith('"')) return invalid();
    const parts = tag.slice(prefix.length + 2, -1).split('.');
    if (parts.length !== count) return invalid();
    for (const revision of parts.slice(0, -2)) decimal(revision, INT64_MAX, 1n);
    return {etag: tag, up: parts.at(-2), down: parts.at(-1)};
}

export function concurrency(v: unknown, h: Headers, instance: string, user: string, direction: Direction) {
    const raw = object(v);
    keys(raw, ['user_id', 'default', 'instance_max', 'override', 'effective']);
    const kind = direction === 'upload' ? 'uc' : 'dc';
    const tag = tagParts(h, [kind, id(instance), id(user)].join('.'), 3);
    const base = integer(raw.default, 1, 16), max = integer(raw.instance_max, 1, 16);
    const override = raw.override === null ? null : integer(raw.override, 1, 16);
    const effective = Math.min(override ?? base, max);
    if (raw.user_id !== user || raw.effective !== effective || tag.up !== String(base) || tag.down !== String(max)) invalid();
    return {etag: tag.etag, base, max, override, effective};
}

function ratePair(value: unknown) {
    const raw = object(value);
    keys(raw, ['upload_kib_s', 'download_kib_s']);
    return {upload_kib_s: integer(raw.upload_kib_s, 0, 1048576), download_kib_s: integer(raw.download_kib_s, 0, 1048576)};
}

function overrides(value: unknown): Rates {
    const raw = object(value);
    keys(raw, ['upload_kib_s', 'download_kib_s']);
    const rate = (v: unknown) => v === null ? null : integer(v, 0, 1048576);
    return {upload_kib_s: rate(raw.upload_kib_s), download_kib_s: rate(raw.download_kib_s)};
}

export function rateValues(v: unknown, user?: string) {
    const raw = object(v);
    keys(raw, user ? ['user_id', 'default', 'override', 'effective'] : ['configured', 'override', 'effective']);
    if (user && raw.user_id !== user) invalid();
    const base = ratePair(user ? raw.default : raw.configured);
    const override = overrides(raw.override), effective = ratePair(raw.effective);
    for (const key of ['upload_kib_s', 'download_kib_s'] as const)
        if (effective[key] !== (override[key] ?? base[key])) invalid();
    return {base, override, effective};
}

export function rates(v: unknown, h: Headers, instance: string, user?: string) {
    const {base, override, effective} = rateValues(v, user);
    const prefix = user ? ['ur', id(instance), id(user)] : ['rd', id(instance)];
    const tag = tagParts(h, prefix.join('.'), user ? 4 : 3);
    // Account tags include startup rates, while the body contains the online defaults.
    for (const [key, field] of [['upload_kib_s', tag.up], ['download_kib_s', tag.down]] as const) {
        decimal(field, 1048576n);
        if (!user && field !== String(base[key])) invalid();
    }
    return {etag: tag.etag, base, override, effective};
}

export function uploadCapacity(value: unknown) {
    const raw = object(value);
    keys(raw, ['active_count', 'record_count', 'max_active_uploads_per_user', 'max_active_uploads_total',
        'max_upload_records_per_user', 'max_upload_records_total', 'upload_idle_timeout_days',
        'upload_max_lifetime_days', 'upload_history_retention_days']);
    const active = decimal(raw.active_count), records = decimal(raw.record_count);
    if (BigInt(active) > BigInt(records)) invalid();
    return {
        active, records,
        activeLimit: integer(raw.max_active_uploads_per_user, 1, 100000),
        instanceActiveLimit: integer(raw.max_active_uploads_total, 0, 100000),
        recordLimit: integer(raw.max_upload_records_per_user, 0, 2147483647),
        instanceRecordLimit: integer(raw.max_upload_records_total, 0, 2147483647),
        idleDays: integer(raw.upload_idle_timeout_days, 1, 3650),
        lifetimeDays: integer(raw.upload_max_lifetime_days, 1, 3650),
        retentionDays: integer(raw.upload_history_retention_days, 1, 3650)
    };
}

export function myConcurrency(client: ApiClient, instance: string, user: string, direction: Direction, signal: AbortSignal) {
    return client.request('/api/v1/users/me/' + direction + '-concurrency', {
        status: 200, signal, decode: (v, h) => concurrency(v, h, instance, user, direction)
    });
}

export function myCapacity(client: ApiClient, signal: AbortSignal) {
    return client.request('/api/v1/users/me/upload-capacity', {status: 200, signal, decode: uploadCapacity});
}

export async function profilePolicies(client: ApiClient, instance: string, user: string, signal: AbortSignal) {
    const [upload, download] = await Promise.all([
        myConcurrency(client, instance, user, 'upload', signal),
        myConcurrency(client, instance, user, 'download', signal)
    ]);
    signal.throwIfAborted();
    const [speed, capacity] = await Promise.all([
        client.request('/api/v1/users/me/transfer-rates', {status: 200, signal, decode: (v, h) => rates(v, h, instance, user)}),
        myCapacity(client, signal)
    ]);
    return {upload, download, speed, capacity};
}

export function rateText(value: number) {
    return value === 0 ? '不限速' : value + ' KiB/s';
}
