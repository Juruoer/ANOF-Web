import {decimal, INT64_MAX, invalid, keys, object, timestamp} from '../api/decode.ts';

const measurements = [
    'unique_objects', 'unique_bytes', 'shared_objects', 'extra_references', 'saved_bytes',
    'envelope_bytes', 'index_bytes', 'active_uploads', 'confirmed_upload_bytes', 'unwritten_bytes',
    'reserved_bytes', 'retained_bytes', 'pending_objects', 'pending_bytes', 'unavailable_bytes', 'quarantined_bytes'
] as const;

function tree(value: unknown) {
    const raw = object(value);
    keys(raw, ['files', 'directories', 'logical_bytes']);
    const files = decimal(raw.files, INT64_MAX);
    const logical = decimal(raw.logical_bytes, INT64_MAX);
    if (files === '0' && logical !== '0') return invalid();
    return {files, directories: decimal(raw.directories, INT64_MAX), logical};
}

export function storageStatistics(value: unknown) {
    const raw = object(value);
    keys(raw, ['sampled_at', 'live', 'trash', ...measurements]);
    const live = tree(raw.live), trash = tree(raw.trash);
    const total = {
        files: String(BigInt(live.files) + BigInt(trash.files)),
        directories: String(BigInt(live.directories) + BigInt(trash.directories)),
        logical: String(BigInt(live.logical) + BigInt(trash.logical))
    };
    const stats = {} as Record<typeof measurements[number], string>;
    for (const key of measurements) stats[key] = decimal(raw[key], INT64_MAX);
    const unique = BigInt(stats.unique_objects), shared = BigInt(stats.shared_objects);
    const extra = BigInt(stats.extra_references), retained = BigInt(stats.retained_bytes);
    if (BigInt(total.files) !== unique + extra || shared > unique || shared > extra ||
        (shared === 0n) !== (extra === 0n) || (unique === 0n && stats.unique_bytes !== '0') ||
        BigInt(total.logical) !== BigInt(stats.unique_bytes) + BigInt(stats.saved_bytes) ||
        (shared === 0n && stats.saved_bytes !== '0')) return invalid();
    // These are subsets of retained storage, not additional charges.
    if (BigInt(stats.pending_bytes) > retained || BigInt(stats.unavailable_bytes) > retained ||
        BigInt(stats.quarantined_bytes) > retained ||
        BigInt(stats.unique_bytes) + BigInt(stats.envelope_bytes) + BigInt(stats.index_bytes) > retained) return invalid();
    if (stats.active_uploads === '0' && (stats.confirmed_upload_bytes !== '0' || stats.unwritten_bytes !== '0')) return invalid();
    return {...stats, sampledAt: timestamp(raw.sampled_at), live, trash, total};
}

export type StorageStatistics = ReturnType<typeof storageStatistics>;
