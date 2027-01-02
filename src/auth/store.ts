import {deletionFailure} from './deletion.ts';
import {AuthApi} from './api.ts';
import {ApiClient} from '../api/client.ts';
import {ApiError, CONFLICT, describeFailure, RECONCILE} from '../api/errors.ts';
import {validateDisplayName, validateInvite, validateLogin, validatePassword} from './protocol.ts';
import type {CurrentUser} from './protocol.ts';

export const INVALID_CREDENTIALS = '账户或密码错误。';
export const ACCOUNT_DISABLED = '账户已禁用，请联系管理员。';

function loginFailure(error: unknown): string {
    if (error instanceof ApiError && error.kind === 'rejected') {
        if (error.status === 401 && error.code === 'INVALID_CREDENTIALS') return INVALID_CREDENTIALS;
        if (error.status === 403 && error.code === 'ACCOUNT_DISABLED') return ACCOUNT_DISABLED;
        if (error.status === 409 && error.code === 'SESSION_LIMIT_REACHED')
            return '活动会话已达上限。请在仍在线的客户端退出其他登录，或等待登录到期、联系管理员。';
    }
    return describeFailure(error);
}

export interface IdentityState {
    phase: 'checking' | 'anonymous' | 'authenticated' | 'error';
    user: CurrentUser | null;
    binding: string | null;
    busy: boolean;
    verification: 'pending' | 'verified' | 'failed';
    epoch: number;
    notice: string;
    logoutUnconfirmed: boolean;
}

export class IdentityStore {
    readonly #auth: AuthApi;
    readonly api: ApiClient;
    #state: IdentityState = {
        phase: 'checking',
        user: null,
        binding: null,
        busy: false,
        notice: '',
        logoutUnconfirmed: false,
        verification: 'pending',
        epoch: 0
    };
    #listeners = new Set<() => void>();
    #generation = 0;
    #refreshing = false;
    #refreshInvalidated = false;
    #refreshQueued = false;
    // 登出意图跨 pagehide/pageshow 保留；只有显式核对或登录成功才能重新开放自动复验。
    #blockAutomaticRefresh = false;

    constructor(api: ApiClient) {
        this.api = api;
        this.#auth = new AuthApi(api);
        api.onUnauthenticated = () => this.invalidate('会话已失效，请重新登录。');
        api.canRequest = (path, options) => (options.identityCheck === true && path === '/api/v1/users/me' && (options.method ?? 'GET') === 'GET') ||
            (path === '/api/v1/users/me/password' && options.identity === false && this.#state.busy) ||
            (options.method === 'POST' && (path === '/api/v1/auth/sessions' || path === '/api/v1/auth/register')) ||
            (options.method === 'DELETE' && path === '/api/v1/auth/session') ||
            (this.#state.phase === 'authenticated' && this.#state.verification === 'verified');
    }

    get checking(): boolean {
        return this.#refreshing;
    }

    get state(): Readonly<IdentityState> {
        return this.#state;
    }

    subscribe(listener: () => void): () => void {
        this.#listeners.add(listener);
        return () => {
            this.#listeners.delete(listener);
        };
    }

    #publish(change: Partial<IdentityState>): void {
        this.#state = {...this.#state, ...change};
        for (const listener of this.#listeners) listener();
    }

    invalidate(notice = ''): void {
        this.#refreshInvalidated = false;
        this.#refreshQueued = false;
        this.#generation++;
        this.api.cancelReads();
        this.#publish({
            phase: 'anonymous',
            user: null,
            binding: null,
            notice,
            verification: 'verified',
            epoch: this.#state.epoch + 1
        });
    }

    suspend(): void {
        this.#refreshInvalidated = this.#refreshing;
        this.#generation++;
        this.api.cancelReads();
        if (!this.#blockAutomaticRefresh) this.#publish({verification: 'pending'});
    }

    async refresh(): Promise<void> {
        if (this.#state.busy) return;
        if (this.#refreshing) {
            // pagehide 作废了在途核对；pageshow 只合并一个后续读取，不重放写入。
            if (this.#refreshInvalidated) this.#refreshQueued = true;
            return;
        }
        this.#refreshing = true;
        this.#refreshInvalidated = false;
        try {
            await this.#readIdentity();
        } finally {
            this.#refreshing = false;
            const queued = this.#refreshQueued;
            this.#refreshQueued = false;
            if (queued && !this.#blockAutomaticRefresh && !this.#state.busy) await this.refresh();
            else this.#publish({});
        }
    }

    async refreshProfile(): Promise<void> {
        const before = this.#state;
        if (!before.user || before.verification !== 'verified' || before.busy) return;
        const generation = this.#generation;
        try {
            const user = await this.#auth.me();
            if (generation !== this.#generation || this.#state !== before) return;
            if (!user.enabled || user.id !== before.user.id || user.instance_id !== before.user.instance_id || user.role !== before.user.role) {
                await this.refreshAutomatically();
                return;
            }
            this.#publish({user});
        } catch (error) {
            if (generation !== this.#generation || this.#state !== before) return;
            if (error instanceof ApiError && error.status === 401) this.invalidate('会话已失效，请重新登录。');
            else throw error;
        }
    }

    async refreshAutomatically(): Promise<void> {
        if (this.#blockAutomaticRefresh) return;
        await this.refresh();
    }

    async #readIdentity(expectedId?: string): Promise<void> {
        const generation = ++this.#generation;
        this.api.cancelReads();
        this.#publish({verification: 'pending'});
        try {
            const result = await this.#auth.me();
            if (generation !== this.#generation) return;
            if (expectedId !== undefined && expectedId !== result.id) throw new ApiError('protocol');
            this.#blockAutomaticRefresh = false;
            if (!result.enabled) {
                this.invalidate('会话已失效，请重新登录。');
                return;
            }
            const binding = `${this.api.origin}|${result.instance_id}|${result.id}`;
            const changed = this.#state.binding !== binding || this.#state.user?.role !== result.role;
            this.#publish({
                phase: 'authenticated',
                user: result,
                binding,
                verification: 'verified',
                notice: this.#state.logoutUnconfirmed && !expectedId ? '此前登出未确认服务端撤销，当前身份已重新核对。' : '',
                logoutUnconfirmed: false,
                epoch: this.#state.epoch + (changed ? 1 : 0)
            });
        } catch (error) {
            if (generation !== this.#generation) return;
            if (error instanceof ApiError && error.status === 401) {
                if (this.#state.user) this.invalidate('会话已失效，请重新登录。');
                else this.#publish({phase: 'anonymous', verification: 'verified'});
            } else this.#publish({
                phase: this.#state.phase === 'checking' ? 'error' : this.#state.phase,
                verification: 'failed',
                notice: describeFailure(error)
            });
        }
    }

    async #mutation(action: () => Promise<void>): Promise<void> {
        if (this.#state.busy) throw new ApiError('busy');
        this.#publish({busy: true, notice: ''});
        try {
            await action();
        } finally {
            this.#publish({busy: false});
        }
    }

    // 核对不会把未知写入改判为成功，也不会在未知登出后自动恢复受保护视图。
    async #reconcileAnonymous(): Promise<string> {
        try {
            await this.#auth.me();
            return '服务器仍报告有效登录。请明确重新核对身份或再次发起登出。';
        } catch (error) {
            return error instanceof ApiError && error.status === 401 ? '当前请求未获身份认证；这不证明此前的写入未生效。' : '当前身份也未能核实。';
        }
    }

    async login(login: string, password: string): Promise<void> {
        validateLogin(login);
        validatePassword(password);
        await this.#mutation(async () => {
            this.invalidate();
            const generation = this.#generation;
            try {
                const result = await this.#auth.login(login, password);
                if (generation !== this.#generation) return;
                await this.#readIdentity(result.id);
            } catch (error) {
                if (generation !== this.#generation) return;
                const notice = loginFailure(error) + (error instanceof ApiError && error.kind === 'unknown' ? ` ${await this.#reconcileAnonymous()}` : '');
                if (generation === this.#generation) this.#publish({notice});
            }
        });
    }

    async register(login: string, displayName: string, password: string, invite: string): Promise<boolean> {
        validateLogin(login);
        validateDisplayName(displayName);
        validatePassword(password);
        validateInvite(invite);
        let confirmed = false;
        await this.#mutation(async () => {
            this.invalidate();
            const generation = this.#generation;
            try {
                await this.#auth.register(login, displayName, password, invite);
                if (generation !== this.#generation) return;
                confirmed = true;
                this.#publish({notice: '注册成功！'});
            } catch (error) {
                if (generation !== this.#generation) return;
                this.#publish({notice: describeFailure(error) + (error instanceof ApiError && error.kind === 'unknown' ? ' 请通过登录核对账户是否已创建，或请管理员核对；不要重复消耗邀请。' : '')});
                if (error instanceof ApiError && error.kind === 'unknown') await this.#reconcileAnonymous();
            }
        });
        return confirmed;
    }

    async logout(): Promise<void> {
        await this.#mutation(async () => {
            this.#blockAutomaticRefresh = true;
            this.invalidate();
            const generation = this.#generation;
            try {
                await this.api.waitForMutation();
                await this.#auth.logout();
                if (generation === this.#generation) this.#publish({notice: '已确认登出。', logoutUnconfirmed: false});
            } catch (error) {
                if (generation !== this.#generation) return;
                const notice = `${describeFailure(error)} 未确认服务端撤销；本地身份已清除。 ${await this.#reconcileAnonymous()}`;
                if (generation === this.#generation) this.#publish({notice, logoutUnconfirmed: true});
            }
        });
    }

    async updateName(name: string): Promise<boolean> {
        validateDisplayName(name);
        const before = this.#state.user;
        if (!before || this.#state.verification !== 'verified') throw new ApiError('busy');
        const generation = this.#generation;
        let confirmed = false;
        await this.#mutation(async () => {
            try {
                const result = await this.#auth.updateName(name, before.etag);
                if (generation !== this.#generation) return;
                if (result.id !== before.id) throw new ApiError('unknown');
                await this.#readIdentity(before.id);
                confirmed = true;
                this.#publish({notice: '显示名称已更新。'});
            } catch (error) {
                if (generation !== this.#generation) return;
                if (error instanceof ApiError && (error.status === 412 || error.kind === 'unknown')) {
                    await this.#readIdentity(before.id);
                    this.#publish({notice: error.status === 412 ? CONFLICT : RECONCILE});
                } else this.#publish({notice: describeFailure(error)});
            }
        });
        return confirmed;
    }

    async deleteAccount(password: string): Promise<void> {
        validatePassword(password);
        const before = this.#state.user;
        if (!before || before.role !== 'member' || this.#state.verification !== 'verified') throw new ApiError('busy');
        const generation = this.#generation, epoch = this.#state.epoch;
        await this.#mutation(async () => {
            try {
                await this.api.waitForMutation();
                if (generation !== this.#generation) return;
                await this.#auth.deleteAccount(before, password);
                if (epoch !== this.#state.epoch) return;
                this.#blockAutomaticRefresh = true;
                this.invalidate('注销申请已受理。');
            } catch (error) {
                if (epoch !== this.#state.epoch) return;
                if (error instanceof ApiError && (error.kind === 'unknown' || error.status === 412)) {
                    const notice = error.kind === 'unknown' ? '注销结果未确认，请联系管理员核对注销任务。' : CONFLICT;
                    await this.#readIdentity();
                    if (this.#state.user?.id === before.id || this.#state.phase === 'anonymous') this.#publish({notice});
                } else if (generation === this.#generation) this.#publish({notice: deletionFailure(error)});
            }
        });
    }

    async changePassword(current: string, next: string): Promise<void> {
        validatePassword(current);
        validatePassword(next);
        const before = this.#state.user;
        if (!before || this.#state.verification !== 'verified') throw new ApiError('busy');
        await this.#mutation(async () => {
            this.invalidate();
            const generation = this.#generation;
            try {
                await this.api.waitForMutation();
                await this.#auth.changePassword(current, next, before.etag);
                if (generation === this.#generation) this.#publish({notice: '密码已更新，原会话已失效，请重新登录。'});
            } catch (error) {
                if (generation !== this.#generation) return;
                this.#publish({notice: `${describeFailure(error)} 请重新登录核对密码与资料状态。`});
                if (error instanceof ApiError && (error.kind === 'unknown' || error.status === 412)) await this.#reconcileAnonymous();
            }
        });
    }
}
