import {etag, id, invalid, keys, object, timestamp} from '../api/decode.ts';
import {ApiError, describeFailure} from '../api/errors.ts';
import type {ApiClient} from '../api/client.ts';
import {validatePassword, type User} from './protocol.ts';

export type DeletionState = 'PROCESSING' | 'BLOCKED' | 'COMPLETED';

export function deletionTask(value: unknown, expectedId?: string) {
    const raw = object(value);
    keys(raw, ['user_id', 'state', 'phase', 'reason', 'accepted_at', 'updated_at']);
    const {state, phase, reason} = raw;
    const userId = id(raw.user_id);
    const accepted = timestamp(raw.accepted_at), updated = timestamp(raw.updated_at);
    if (expectedId !== undefined && expectedId !== userId) return invalid();
    if (state !== 'PROCESSING' && state !== 'BLOCKED' && state !== 'COMPLETED') return invalid();
    if (phase !== 'TRANSFERS' && phase !== 'PRIVATE_TREE' && phase !== 'FINALIZE' && phase !== 'DONE') return invalid();
    if (reason !== null && reason !== 'STORAGE_UNAVAILABLE' && reason !== 'INTEGRITY_ERROR') return invalid();
    if ((state === 'BLOCKED') !== (reason !== null) || (state === 'COMPLETED') !== (phase === 'DONE') || updated < accepted) return invalid();
    return {user_id: userId, state, phase, reason, accepted_at: accepted, updated_at: updated} as const;
}

export function acceptedDeletion(value: unknown, target: string) {
    const task = deletionTask(value, target);
    if (task.state !== 'PROCESSING' || task.phase !== 'TRANSFERS' || task.updated_at !== task.accepted_at) return invalid();
    return task;
}

export function requestDeletion(client: ApiClient, path: string, user: User, tag: string, password: string) {
    if (user.role !== 'member') throw new ApiError('local');
    validatePassword(password);
    return client.request(path, {
        method: 'POST', status: 202, etag: etag(tag, 'user', [user.id], user.revision),
        body: {current_password: password}, decode: value => acceptedDeletion(value, user.id)
    });
}

export function deletionFailure(error: unknown): string {
    if (error instanceof ApiError && error.status === 403 && error.code === 'FORBIDDEN')
        return '注销被拒绝，请核对当前密码和操作权限。';
    return describeFailure(error);
}
