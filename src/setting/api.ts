import {storageStatistics} from './statistics.ts';
import {overview, quotaDefaults, quotaDefaultsTag, runtime} from './overview.ts';
import {concurrency, rates, type Direction, type Rates} from './policies.ts';
import {ApiClient} from '../api/client.ts';
import {etag, id, invalid, keys} from '../api/decode.ts';
import {ApiError} from '../api/errors.ts';
import {DEFAULT_PAGE_SIZE, pageQuery, sortQuery, type Sort} from '../api/pagination.ts';
import {empty, user, validatePassword} from '../auth/protocol.ts';
import type {CurrentUser} from '../auth/protocol.ts';
import {DriveApi} from '../drive/api.ts';
import {boundedPage} from '../drive/protocol.ts';
import {adminUser, createdInvite, inputQuantity, invitePage, managedQuota, revealedInvite, storage} from './protocol.ts';
import type {AdminUser, ManagedQuota, QuotaTarget, Storage} from './protocol.ts';

import {postBatch, plainSuccess} from '../api/batch.ts';
import {acceptedDeletion, requestDeletion, deletionTask, type DeletionState} from '../auth/deletion.ts';
import {deletionPage} from './deletions.ts';

function userTargets(profiles: readonly AdminUser[]) {
    return profiles.map(({user, etag: tag}) => ({
        user_id: user.id, if_match: etag(tag, 'user', [user.id], user.revision)
    }));
}

const deleteInviteRejections = new Set([
    'NOT_FOUND', 'UNAUTHENTICATED', 'FORBIDDEN',
    'STORAGE_FULL', 'TEMPORARILY_UNAVAILABLE', 'INTEGRITY_ERROR', 'INTERNAL_ERROR'
]);

export class AdminApi {
    readonly client: ApiClient;
    readonly identity: CurrentUser;

    constructor(client: ApiClient, identity: CurrentUser) {
        if (identity.role !== 'administrator' || !identity.enabled) throw new ApiError('local');
        this.client = client;
        this.identity = identity;
    }

    concurrency(user: string, direction: Direction, signal: AbortSignal, change?: {etag: string; override: number | null}) {
        const instance = this.identity.instance_id;
        return this.client.request(`/api/v1/admin/users/${id(user)}/${direction}-concurrency`, {
            status: 200, signal,
            ...(change ? {method: 'PUT' as const, etag: change.etag, body: {override: change.override}} : {}),
            decode: (v, h) => {
                const policy = concurrency(v, h, instance, user, direction);
                if (change && policy.override !== change.override) invalid();
                return policy;
            }
        });
    }

    rates(user: string | null, signal: AbortSignal, change?: {etag: string; override: Rates}) {
        const path = user === null ? '/api/v1/admin/transfer-rate-defaults' : `/api/v1/admin/users/${id(user)}/transfer-rates`;
        return this.client.request(path, {
            status: 200, signal,
            ...(change ? {method: 'PUT' as const, etag: change.etag, body: change.override} : {}),
            decode: (v, h) => {
                const policy = rates(v, h, this.identity.instance_id, user ?? undefined);
                if (change && (policy.override.upload_kib_s !== change.override.upload_kib_s ||
                    policy.override.download_kib_s !== change.override.download_kib_s)) invalid();
                return policy;
            }
        });
    }

    users(cursor?: string, signal?: AbortSignal, sort?: Sort) {
        return this.client.request(`/api/v1/admin/users?${pageQuery(DEFAULT_PAGE_SIZE, cursor)}${sortQuery('users', sort)}`, {
            status: 200, ...(signal ? {signal} : {}),
            decode: v => boundedPage(v, user)
        });
    }

    user(userId: string, signal?: AbortSignal) {
        return this.client.request(`/api/v1/admin/users/${id(userId)}`, {
            status: 200, ...(signal ? {signal} : {}), decode: (v, h) => {
                const result = adminUser(v, h);
                if (result.user.id !== userId) invalid();
                return result;
            }
        });
    }

    deleteUser(before: AdminUser, password: string) {
        return requestDeletion(this.client, `/api/v1/admin/users/${id(before.user.id)}/deletion`, before.user, before.etag, password);
    }

    deletion(userId: string, signal?: AbortSignal) {
        return this.client.request(`/api/v1/admin/users/${id(userId)}/deletion`, {
            status: 200, ...(signal ? {signal} : {}), decode: value => deletionTask(value, userId)
        });
    }

    deletions(state?: DeletionState, cursor?: string, signal?: AbortSignal) {
        const query = pageQuery(DEFAULT_PAGE_SIZE, cursor) + (state ? `&state=${encodeURIComponent(state)}` : '');
        return this.client.request(`/api/v1/admin/user-deletions?${query}`, {
            status: 200, responseLimit: 131072, ...(signal ? {signal} : {}), decode: value => deletionPage(value, state)
        });
    }

    deleteUsers(profiles: readonly AdminUser[], password: string) {
        validatePassword(password);
        return postBatch(this.client, '/api/v1/admin/user-deletions/batch', 'user_id', userTargets(profiles), (row, target) => {
            keys(row, ['id', 'outcome', 'task']);
            return {task: acceptedDeletion(row.task, target)};
        }, {current_password: password});
    }

    disableUsers(profiles: readonly AdminUser[]) {
        return postBatch(this.client, '/api/v1/admin/users/batch/disable', 'user_id', userTargets(profiles), plainSuccess);
    }

    revokeInvites(ids: readonly string[]) {
        return postBatch(this.client, '/api/v1/admin/invites/batch/revoke', 'invite_id', ids.map(invite_id => ({invite_id})), plainSuccess);
    }

    setEnabled(before: AdminUser, enabled: boolean) {
        if (before.user.role === 'administrator' && !enabled) throw new ApiError('local');
        return this.client.request(`/api/v1/admin/users/${id(before.user.id)}`, {
            method: 'PATCH', status: 200, etag: before.etag, body: {enabled}, decode: (v, h) => {
                const result = adminUser(v, h);
                if (result.user.id !== before.user.id || result.private_space_id !== before.private_space_id || result.user.role !== before.user.role || result.user.login !== before.user.login || result.user.enabled !== enabled) invalid();
                return result;
            }
        });
    }

    async publicSpace(signal?: AbortSignal): Promise<string> {
        const spaces = await new DriveApi(this.client, this.identity).spaces(signal);
        const found = spaces.find(space => space.kind === 'public');
        if (!found) return invalid();
        return found.id;
    }

    #quotaPath(target: QuotaTarget): string {
        return `/api/v1/admin/spaces/${id(target.space)}${target.user === null ? '' : `/contributions/${id(target.user)}`}/quota`;
    }

    quota(target: QuotaTarget, signal?: AbortSignal) {
        return this.client.request(this.#quotaPath(target), {
            status: 200, ...(signal ? {signal} : {}),
            decode: (v, h) => managedQuota(v, h, target)
        });
    }

    setQuota(before: Pick<ManagedQuota, 'space_id' | 'user_id' | 'etag'>, bytes: string, nodes: string) {
        const target = {space: before.space_id, user: before.user_id};
        const limit = {bytes: inputQuantity(bytes), nodes: inputQuantity(nodes)};
        return this.client.request(this.#quotaPath(target), {
            method: 'PUT', status: 200, etag: before.etag, body: {limit}, decode: (v, h) => {
                const result = managedQuota(v, h, target);
                if (result.quota.limit.bytes !== bytes || result.quota.limit.nodes !== nodes) invalid();
                return result;
            }
        });
    }

    invites(cursor?: string, signal?: AbortSignal, sort?: Sort) {
        return this.client.request(`/api/v1/admin/invites?${pageQuery(DEFAULT_PAGE_SIZE, cursor)}${sortQuery('invites', sort)}`, {
            status: 200, ...(signal ? {signal} : {}),
            decode: invitePage
        });
    }

    createInvite(maxUses: number, seconds: number) {
        if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 10000 || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 2592000) throw new ApiError('local');
        return this.client.request('/api/v1/admin/invites', {
            method: 'POST', status: 201, body: {max_uses: maxUses, valid_for_seconds: seconds}, decode: v => {
                const result = createdInvite(v);
                if (result.invite.created_by !== this.identity.id || result.invite.max_uses !== maxUses || Date.parse(result.invite.expires_at) - Date.parse(result.invite.created_at) !== seconds * 1000 || result.invite.expires_at.slice(20) !== result.invite.created_at.slice(20)) invalid();
                return result;
            }
        });
    }

    revealInvite(inviteId: string, signal?: AbortSignal) {
        return this.client.request(`/api/v1/admin/invites/${id(inviteId)}/reveal`, {
            method: 'POST', status: 200, body: {}, ...(signal ? {signal} : {}),
            decode: value => revealedInvite(value, inviteId)
        });
    }

    deleteInvite(inviteId: string) {
        return this.client.request(`/api/v1/admin/invites/${id(inviteId)}/history`, {
            method: 'DELETE', status: 204, decode: empty
        });
    }

    deleteInvites(ids: readonly string[]) {
        return postBatch(this.client, '/api/v1/admin/invites/batch/delete', 'invite_id',
            ids.map(invite_id => ({invite_id})), plainSuccess, {}, deleteInviteRejections);
    }

    revoke(inviteId: string) {
        return this.client.request(`/api/v1/admin/invites/${id(inviteId)}/revoke`, {
            method: 'POST',
            status: 204,
            decode: empty
        });
    }

    overview(signal: AbortSignal) {
        return this.client.request('/api/v1/admin/overview', {
            status: 200, signal, decode: v => overview(v, this.identity.instance_id)
        });
    }

    runtime(signal: AbortSignal) {
        return this.client.request('/api/v1/admin/runtime', {status: 200, signal, decode: runtime});
    }

    quotaDefaults(signal: AbortSignal, change?: {etag: string; limits: ReturnType<typeof quotaDefaults>}) {
        const instance = this.identity.instance_id;
        const body = change && quotaDefaults(change.limits);
        return this.client.request('/api/v1/admin/quota-defaults', {
            status: 200, signal,
            ...(change && body ? {method: 'PUT' as const, etag: quotaDefaultsTag(change.etag, instance), body} : {}),
            decode: (v, h) => {
                const limits = quotaDefaults(v);
                if (body && JSON.stringify(limits) !== JSON.stringify(body)) invalid();
                return {limits, etag: quotaDefaultsTag(h.get('etag'), instance)};
            }
        });
    }

    statistics(signal: AbortSignal) {
        return this.client.request('/api/v1/admin/storage/statistics', {status: 200, signal, decode: storageStatistics});
    }

    storage(signal?: AbortSignal) {
        return this.client.request('/api/v1/admin/storage', {
            status: 200, ...(signal ? {signal} : {}),
            decode: (v, h) => storage(v, h, this.identity.instance_id)
        });
    }

    setStorage(before: Storage, bytes: string) {
        const budget = inputQuantity(bytes);
        if (before.instance_id !== this.identity.instance_id) invalid();
        const tag = etag(before.etag, 'storage', [this.identity.instance_id]);
        return this.client.request('/api/v1/admin/storage', {
            method: 'PUT', status: 200, etag: tag, body: {content_budget_bytes: budget}, decode: (v, h) => {
                const result = storage(v, h, this.identity.instance_id);
                if (result.content_budget_bytes !== budget) invalid();
                return result;
            }
        });
    }
}
