import {batchNotice} from '../api/batchNotice.ts';
import {selectionReport, stopReasons, validateSelection} from '../api/batch.ts';
import type {Sort} from '../api/pagination.ts';
import {ApiError, CONFLICT, describeFailure} from '../api/errors.ts';
import type {User} from '../auth/protocol.ts';
import type {AdminApi} from './api.ts';
import {inviteStatus, type AdminUser, type Invite, type ManagedQuota} from './protocol.ts';

import type {Overview} from './overview.ts';

export type AdminRoute =
    { kind: 'users' }
    | { kind: 'invites' }
    | { kind: 'resources' }
    | { kind: 'user'; user: string }
    | { kind: 'privateQuota'; user: string }
    | { kind: 'contributionQuota'; user: string };

export class AdminStore {
    readonly api: AdminApi;
    route: AdminRoute = {kind: 'users'};
    sort: Sort = {by: 'login', order: 'asc'};
    asOf = '';

    async setSort(sort: Sort): Promise<void> {
        this.sort = sort;
        await this.refresh(false);
    }

    users: User[] = [];
    invites: Invite[] = [];
    detail: AdminUser | null = null;
    quota: ManagedQuota | null = null;
    overview: Overview | null = null;
    next: string | null = null;
    cursor: string | undefined;
    previous: (string | undefined)[] = [];
    loading = false;
    refreshing = false;
    writing = false;
    error = false;
    notice = '';
    onChange: () => void = () => {
    };
    #epoch = 0;
    #alive = true;
    #controller = new AbortController();
    #secret = '';
    #reveal: AbortController | undefined;
    #pendingDeletes = new Set<string>();
    #secretEpoch = 0;
    #secretTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(api: AdminApi) {
        this.api = api;
    }

    get secret(): string {
        return this.#secret;
    }

    get secretEpoch(): number {
        return this.#secretEpoch;
    }

    get revealing(): boolean {
        return !!this.#reveal;
    }

    get pendingDeletes(): string[] {
        return [...this.#pendingDeletes].slice(0, 100);
    }

    #showSecret(token: string): void {
        this.#secret = token;
        this.#secretTimer = setTimeout(() => this.clearSecret(), 120_000);
        this.onChange();
    }

    clearSecret(notify = true): void {
        this.#secretEpoch++;
        this.#secret = '';
        this.#reveal?.abort();
        this.#reveal = undefined;
        clearTimeout(this.#secretTimer);
        this.#secretTimer = undefined;
        if (notify && this.#alive) this.onChange();
    }

    #clearData(): void {
        this.users = [];
        this.invites = [];
        this.detail = null;
        this.quota = null;
        this.overview = null;
        this.next = null;
    }

    destroy(): void {
        this.#alive = false;
        this.#pendingDeletes.clear();
        this.#epoch++;
        this.#controller.abort();
        this.clearSecret(false);
        this.#clearData();
        this.previous = [];
        this.onChange = () => {
        };
    }

    async go(route: AdminRoute): Promise<void> {
        if (this.writing || !this.#alive) return;
        this.sort = route.kind === 'invites' ? {by: 'created_at', order: 'desc'} : {by: 'login', order: 'asc'};
        this.previous = [];
        this.notice = '';
        await this.#read(route);
    }

    async refresh(retain = true): Promise<void> {
        if (!this.writing && this.#alive) {
            this.previous = [];
            this.notice = '';
            await this.#read(this.route, undefined, false, retain);
        }
    }

    async nextPage(): Promise<void> {
        if (!this.next || this.loading || this.writing || !this.#alive) return;
        this.previous = [...this.previous.slice(-3), this.cursor];
        await this.#read(this.route, this.next);
    }

    async previousPage(): Promise<void> {
        if (!this.previous.length || this.loading || this.writing || !this.#alive) return;
        await this.#read(this.route, this.previous.pop());
    }

    async #read(route: AdminRoute, cursor?: string, preserveSecret = false, retain = false): Promise<void> {
        if (!this.#alive) return;
        if (!preserveSecret) this.clearSecret(false);
        const epoch = ++this.#epoch;
        this.#controller.abort();
        this.#controller = new AbortController();
        const signal = this.#controller.signal;
        this.route = route;
        this.cursor = cursor;
        this.refreshing = retain && !this.error && !this.loading;
        this.loading = true;
        this.error = false;
        if (!this.refreshing) this.#clearData();
        this.onChange();
        try {
            let asOf = '';
            let users: User[] = [], invites: Invite[] = [], detail: AdminUser | null = null,
                quota: ManagedQuota | null = null, overview: Overview | null = null, next: string | null = null;
            if (route.kind === 'users') {
                const page = await this.api.users(cursor, signal, this.sort);
                users = page.items;
                next = page.next_cursor;
            } else if (route.kind === 'invites') {
                const page = await this.api.invites(cursor, signal, this.sort);
                invites = page.items;
                asOf = page.as_of;
                next = page.next_cursor;
            } else if (route.kind === 'resources') {
                [overview, quota] = await Promise.all([
                    this.api.overview(signal),
                    this.api.publicSpace(signal).then(space => this.api.quota({space, user: null}, signal))
                ]);
            } else {
                detail = await this.api.user(route.user, signal);
                if (route.kind === 'privateQuota') quota = await this.api.quota({
                    space: detail.private_space_id,
                    user: null
                }, signal);
                if (route.kind === 'contributionQuota') quota = await this.api.quota({
                    space: await this.api.publicSpace(signal),
                    user: detail.user.id
                }, signal);
            }
            if (!this.#alive || epoch !== this.#epoch) return;
            this.asOf = asOf;
            this.users = users;
            this.invites = invites;
            this.detail = detail;
            this.quota = quota;
            this.overview = overview;
            this.next = next;
        } catch (error) {
            if (!this.#alive || epoch !== this.#epoch) return;
            this.#clearData();
            this.error = true;
            this.notice = describeFailure(error);
        } finally {
            if (this.#alive && epoch === this.#epoch) {
                this.loading = false;
                this.refreshing = false;
                this.onChange();
            }
        }
    }

    async run(action: () => Promise<unknown>, success: string | (() => string)): Promise<void> {
        if (!this.#alive || this.loading || this.writing) throw new ApiError('busy');
        this.clearSecret(false);
        this.writing = true;
        this.notice = '';
        this.onChange();
        let notice = '';
        try {
            await action();
            notice = typeof success === 'string' ? success : success();
        } catch (error) {
            notice = error instanceof ApiError && error.status === 412 ? CONFLICT : describeFailure(error);
            if (error instanceof ApiError && error.status === 409 && error.code === 'QUOTA_EXCEEDED') notice = '配额上限低于当前已用加预留，服务器已拒绝修改。请核对最新计量后重新决定。';
        } finally {
            if (this.#alive) {
                // 对当前资源重新读取只是核对，不将未知写入改判为成功，也不重新发送写请求。
                await this.#read(this.route, this.cursor, true, this.route.kind === 'resources');
                if (this.#alive) {
                    this.writing = false;
                    this.notice = notice + (this.error ? ' 当前资源也未能重新读取。' : '');
                    this.onChange();
                }
            }
        }
    }

    async disableSelected(users: User[]) {
        validateSelection(users, this.users);
        const signal = this.#controller.signal;
        let report = '';
        await this.run(async () => {
            const skipped = new Map<string, string>();
            const profiles = new Map<string, AdminUser>();
            for (const user of users) {
                signal.throwIfAborted();
                if (user.role === 'administrator') skipped.set(user.id, '跳过：无法禁用管理员。');
                else if (!user.enabled) skipped.set(user.id, '跳过：用户已禁用。');
                else {
                    try {
                        const profile = await this.api.user(user.id, signal);
                        if (!profile.user.enabled) skipped.set(user.id, '跳过：用户已禁用。');
                        else if (profile.user.revision !== user.revision || profile.user.role !== 'member')
                            skipped.set(user.id, '跳过：资料已变化，请刷新后重新确认。');
                        else profiles.set(user.id, profile);
                    } catch (error) {
                        if (error instanceof ApiError && error.status === 404) skipped.set(user.id, '跳过：账户已不可见。');
                        else {
                            report = '未发送禁用请求，读取目标资料失败。' + describeFailure(error);
                            return;
                        }
                    }
                }
            }
            report = await selectionReport('禁用用户', users, u => u.login, skipped,
                eligible => this.api.disableUsers(eligible.map(u => profiles.get(u.id)!)),
                async user => (await this.api.user(user.id, signal)).user.enabled ? '账户当前已启用。' : '账户当前已禁用。',
                signal);
        }, () => report);
    }

    async revokeSelected(items: Invite[]) {
        validateSelection(items, this.invites);
        const signal = this.#controller.signal;
        let report = '';
        await this.run(async () => {
            const skipped = new Map<string, string>();
            for (const item of items) {
                const status = inviteStatus(item, this.asOf);
                if (status !== '有效') skipped.set(item.id, `跳过：${status}。`);
            }
            let snapshot: ReturnType<AdminApi['invites']> | undefined;
            report = await selectionReport('撤销邀请', items, () => '', skipped,
                eligible => this.api.revokeInvites(eligible.map(i => i.id)),
                async invite => {
                    snapshot ??= this.api.invites(this.cursor, signal, this.sort);
                    const current = (await snapshot).items.find(i => i.id === invite.id);
                    if (!current) return '当前页未查到该邀请。';
                    return current.revoked_at ? `当前撤销时间：${new Date(current.revoked_at).toLocaleString('zh-CN')}。` : '当前邀请尚未撤销。';
                }, signal);
        }, () => report);
    }

    async createInvite(max: number, seconds: number): Promise<void> {
        await this.run(async () => {
            const epoch = this.#secretEpoch;
            const result = await this.api.createInvite(max, seconds);
            if (!this.#alive || epoch !== this.#secretEpoch) return;
            this.#showSecret(result.token);
        }, '邀请已创建。');
    }

    async revealInvite(inviteId: string): Promise<void> {
        if (!this.#alive || this.loading || this.writing || this.revealing ||
            !this.invites.some(item => item.id === inviteId)) return;
        this.clearSecret(false);
        const controller = new AbortController();
        this.#reveal = controller;
        this.notice = '';
        this.onChange();
        try {
            const result = await this.api.revealInvite(inviteId, controller.signal);
            if (controller.signal.aborted) return;
            this.invites = this.invites.map(item => item.id === inviteId ? result.invite : item);
            this.#showSecret(result.token);
        } catch (error) {
            if (controller.signal.aborted) return;
            if (error instanceof ApiError && error.status === 404) {
                this.notice = '邀请记录不存在，正在刷新列表。';
                this.onChange();
                await this.refresh();
            } else {
                this.notice = error instanceof ApiError && error.kind === 'unknown'
                    ? '未能读取邀请码，请重新查看。' : describeFailure(error);
            }
        } finally {
            if (this.#reveal === controller) {
                this.#reveal = undefined;
                this.onChange();
            }
        }
    }

    deleteInvite(inviteId: string) {
        if (!this.invites.some(item => item.id === inviteId)) throw new ApiError('local');
        return this.#deleteInvites([inviteId], false);
    }

    deleteSelected(items: Invite[]) {
        validateSelection(items, this.invites);
        return this.#deleteInvites(items.map(item => item.id), true);
    }

    retryDeletes(ids: string[]) {
        if (!ids.length || ids.some(id => !this.#pendingDeletes.has(id))) throw new ApiError('local');
        return this.#deleteInvites(ids, ids.length > 1);
    }

    async #deleteInvites(ids: string[], batch: boolean) {
        let report = '';
        await this.run(async () => {
            this.cursor = undefined;
            this.previous = [];
            try {
                if (!batch) {
                    await this.api.deleteInvite(ids[0]!);
                    this.#pendingDeletes.delete(ids[0]!);
                    report = '邀请记录已删除。';
                    return;
                }
                const results = await this.api.deleteInvites(ids);
                if (!this.#alive) return;
                report = batchNotice('删除邀请记录', results.map(result => {
                    if (result.outcome === 'UNKNOWN') this.#pendingDeletes.add(result.id);
                    if (result.outcome === 'SUCCEEDED') this.#pendingDeletes.delete(result.id);
                    if (result.outcome === 'REJECTED') {
                        if (result.code === 'NOT_FOUND') this.#pendingDeletes.delete(result.id);
                        return {...result, reason: describeFailure(new ApiError('rejected', 0, result.code))};
                    }
                    if (result.outcome === 'NOT_EXECUTED') return {...result, reason: stopReasons[result.code] ?? '未执行'};
                    return result;
                }), '已删除');
            } catch (error) {
                if (this.#alive && error instanceof ApiError && error.kind === 'unknown') {
                    for (const id of ids) this.#pendingDeletes.add(id);
                    report = '删除结果未知，请核对邀请列表。';
                } else if (!batch && error instanceof ApiError && error.status === 404 && error.code === 'NOT_FOUND') {
                    this.#pendingDeletes.delete(ids[0]!);
                    report = '邀请记录不存在，无法确认此前的删除结果。';
                } else throw error;
            }
        }, () => report);
    }
}
