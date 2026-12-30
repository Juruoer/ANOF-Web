import {decimal, id, INT64_MAX, invalid, keys, object, text, timestamp} from '../api/decode.ts';
import {integer, storageSnapshot} from './protocol.ts';
import {rateValues} from './policies.ts';

export function quotaDefaults(value: unknown) {
    const raw = object(value);
    keys(raw, ['private', 'contribution']);
    function limit(value: unknown) {
        const item = object(value);
        keys(item, ['bytes', 'nodes']);
        return {bytes: decimal(item.bytes, INT64_MAX), nodes: decimal(item.nodes, INT64_MAX, 1n)};
    }
    return {private: limit(raw.private), contribution: limit(raw.contribution)};
}

export function quotaDefaultsTag(value: unknown, instance: string) {
    const tag = text(value, 64);
    const prefix = '"qd.' + id(instance) + '.';
    if (!tag.startsWith(prefix) || !tag.endsWith('"')) return invalid();
    decimal(tag.slice(prefix.length, -1), INT64_MAX, 1n);
    return tag;
}

export function runtime(value: unknown) {
    const raw = object(value);
    keys(raw, ['concurrent_uploads', 'concurrent_downloads', 'anonymous_downloads', 'sampled_at']);
    const downloads = integer(raw.concurrent_downloads, 0, 16);
    return {
        uploads: integer(raw.concurrent_uploads, 0, 16), downloads,
        anonymous: integer(raw.anonymous_downloads, 0, downloads),
        sampledAt: timestamp(raw.sampled_at)
    };
}

const transferBounds = {
    max_upload_rate_kib_s_total: [0, 1048576], max_download_rate_kib_s_total: [0, 1048576],
    max_concurrent_uploads_total: [1, 16], max_concurrent_downloads_total: [1, 16],
    default_concurrent_uploads: [1, 16], default_concurrent_downloads: [1, 16],
    max_active_uploads_per_user: [1, 100000], max_active_uploads_total: [0, 100000],
    max_upload_records_per_user: [0, 2147483647], max_upload_records_total: [0, 2147483647],
    upload_idle_timeout_days: [1, 3650], upload_max_lifetime_days: [1, 3650],
    upload_history_retention_days: [1, 3650], max_concurrent_anonymous_downloads: [1, 16],
    max_anonymous_download_rate_kib_s: [1, 1048576]
} as const;
const sharingBounds = {
    default_expiration_days: [1, 3650], max_expiration_days: [1, 3650],
    max_active_shares_per_user: [1, 100000], max_active_shares_total: [1, 1000000],
    share_history_retention_days: [1, 3650], access_session_lifetime_minutes: [1, 10080]
} as const;

function limits<K extends string>(value: unknown, bounds: Record<K, readonly [number, number]>) {
    const raw = object(value);
    keys(raw, Object.keys(bounds));
    const result = {} as Record<K, number>;
    for (const key in bounds) result[key] = integer(raw[key], bounds[key][0], bounds[key][1]);
    return result;
}

export function overview(value: unknown, instance: string) {
    const raw = object(value);
    keys(raw, ['users', 'shares', 'runtime', 'storage', 'quota_defaults', 'transfer_rate_defaults',
        'transfer_limits', 'sharing_limits', 'metadata_sampled_at']);
    const users = object(raw.users), shares = object(raw.shares);
    keys(users, ['registered', 'limit']);
    keys(shares, ['active']);
    const transfer = limits(raw.transfer_limits, transferBounds);
    const sharing = limits(raw.sharing_limits, sharingBounds);
    if (transfer.upload_idle_timeout_days > transfer.upload_max_lifetime_days ||
        sharing.default_expiration_days > sharing.max_expiration_days) invalid();
    return {
        registered: integer(users.registered, 0, 10000), userLimit: integer(users.limit, 1, 10000),
        shares: integer(shares.active, 0, 1000000), sampledAt: timestamp(raw.metadata_sampled_at),
        runtime: runtime(raw.runtime), storage: storageSnapshot(raw.storage, instance),
        defaults: quotaDefaults(raw.quota_defaults), rates: rateValues(raw.transfer_rate_defaults).effective,
        transfer, sharing
    };
}
export type Overview = ReturnType<typeof overview>;
