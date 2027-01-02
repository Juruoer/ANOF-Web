import {invalid, object} from '../api/decode.ts';

const flags = [
    'sharing', 'share_save', 'preview', 'preview_utf16', 'preview_quicktime',
    'session_management', 'cookie_login', 'security_events', 'admin_audit_events', 'storage_statistics'
] as const;
export type Capabilities = Readonly<Record<typeof flags[number], boolean>>;

export function serverInfo(value: unknown): Capabilities {
    const info = object(value);
    if (info.api_version !== 'v1') return invalid();
    const raw = object(info.capabilities);
    const result = {} as Record<typeof flags[number], boolean>;
    for (const key of flags) {
        if (Object.hasOwn(raw, key) && typeof raw[key] !== 'boolean') return invalid();
        result[key] = Object.hasOwn(raw, key) && raw[key] === true;
    }
    return Object.freeze(result);
}
