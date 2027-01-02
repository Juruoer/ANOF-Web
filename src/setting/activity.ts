import {decimal, id, INT64_MAX, invalid, keys, object, page, timestamp} from '../api/decode.ts';
import {pageQuery} from '../api/pagination.ts';
import type {ApiClient} from '../api/client.ts';
import {exactBytes} from '../components/quantity.ts';
import {loginSource} from './sessions.ts';

export const categories = {
    account: '账户', session: '登录会话', invitation: '邀请', quota: '配额', transfer: '传输', maintenance: '维护'
};
const actors = {user: '用户', registration: '注册流程', local_operator: '本地操作员', system: '系统'};
const outcomes = {not_started: '未开始', confirmed: '已确认', unknown: '结果未知'};
type Category = keyof typeof categories;
type Schema = readonly [Category, string, 'empty' | 'login' | 'count' | 'invite' | 'quota' | 'defaults' |
    'rates' | 'override' | 'budget' | 'number' | 'repair'];
const common = {
    user_enabled: ['account', '启用账户', 'empty'],
    user_disabled: ['account', '禁用账户', 'empty'],
    administrator_password_reset: ['account', '管理员重置密码', 'empty'],
    deletion_requested: ['account', '受理账户注销', 'empty'],
    deletion_completed: ['account', '账户注销完成', 'empty'],
    private_quota_changed: ['quota', '修改个人空间配额', 'quota'],
    contribution_quota_changed: ['quota', '修改公共空间贡献配额', 'quota'],
    upload_limit_changed: ['transfer', '修改上传并发上限', 'override'],
    download_limit_changed: ['transfer', '修改下载并发上限', 'override'],
    rates_changed: ['transfer', '修改传输速率', 'rates']
} as const;
const security = {
    ...common,
    user_registered: ['account', '注册账户', 'empty'],
    password_changed: ['account', '修改密码', 'empty'],
    display_name_changed: ['account', '修改显示名称', 'empty'],
    login_succeeded: ['session', '登录成功', 'login'],
    login_failed: ['session', '登录失败', 'login'],
    logged_out: ['session', '退出登录', 'count'],
    session_revoked: ['session', '退出指定登录', 'count'],
    other_sessions_revoked: ['session', '退出其他所有登录', 'count']
} as const;
const audit = {
    ...common,
    user_registered: ['account', '注册账户', 'invite'],
    user_limit_changed: ['account', '修改用户数量上限', 'number'],
    invite_created: ['invitation', '创建邀请', 'invite'],
    invite_revealed: ['invitation', '查看邀请码', 'invite'],
    invite_revoked: ['invitation', '撤销邀请', 'invite'],
    invite_deleted: ['invitation', '删除邀请', 'invite'],
    public_quota_changed: ['quota', '修改公共空间配额', 'quota'],
    quota_defaults_changed: ['quota', '修改默认空间配额', 'defaults'],
    storage_budget_changed: ['quota', '修改存储预算', 'budget'],
    rate_defaults_changed: ['transfer', '修改用户默认速率', 'rates'],
    plan_started: ['maintenance', '开始修复计划', 'repair'],
    action_prepared: ['maintenance', '准备修复操作', 'repair'],
    action_applied: ['maintenance', '执行修复操作', 'repair'],
    action_verified: ['maintenance', '验证修复操作', 'repair'],
    plan_completed: ['maintenance', '完成修复计划', 'repair']
} as const;

export type Scope = 'self' | 'audit' | {user: string};
export function catalog(scope: Scope): Readonly<Record<string, Schema>> {
    return scope === 'audit' ? audit : security;
}

function lookup<T>(map: Readonly<Record<string, T>>, key: unknown): T {
    return typeof key === 'string' && Object.hasOwn(map, key) ? map[key]! : invalid();
}

type Fields = Record<string, string>;
const quantity = (value: unknown) => decimal(value, INT64_MAX);
function quota(value: unknown, prefix = ''): Fields {
    const raw = object(value);
    keys(raw, ['bytes', 'nodes']);
    return {[prefix + '容量']: exactBytes(quantity(raw.bytes)), [prefix + '节点数']: quantity(raw.nodes)};
}
function rate(value: unknown) {
    return value === null ? '默认' : quantity(value) === '0' ? '不限速' : value + ' KiB/s';
}

function details(kind: Schema[2], value: unknown): Fields {
    const raw = object(value);
    switch (kind) {
        case 'empty':
            keys(raw, []);
            return {};
        case 'invite':
            keys(raw, ['invite_id']);
            return {'邀请 ID': id(raw.invite_id)};
        case 'repair':
            keys(raw, ['outcome']);
            return {'执行结果': lookup(outcomes, raw.outcome)};
        case 'count':
            keys(raw, ['count']);
            if (typeof raw.count !== 'number' || !Number.isInteger(raw.count) || raw.count < 1 || raw.count > 128) return invalid();
            return {'退出登录数': String(raw.count)};
        case 'login': {
            keys(raw, ['credential_mode', 'source_ip', 'client_name', 'platform']);
            const mode = lookup({cookie: 'Cookie', bearer: 'Bearer'}, raw.credential_mode);
            if (raw.source_ip === null) {
                if (raw.client_name !== null || raw.platform !== null) return invalid();
                return {'登录方式': mode};
            }
            const source = loginSource(raw);
            return {'登录方式': mode, '登录时 IP': source.ip, '客户端': source.name ?? '—', '平台': source.platform ?? '—'};
        }
    }
    keys(raw, ['before', 'after']);
    const result: Fields = {};
    for (const [prefix, entry] of [['变更前', raw.before], ['变更后', raw.after]] as const) {
        switch (kind) {
            case 'quota': Object.assign(result, quota(entry, prefix)); break;
            case 'defaults': {
                const defaults = object(entry);
                keys(defaults, ['private', 'contribution']);
                Object.assign(result, quota(defaults.private, prefix + '个人空间'), quota(defaults.contribution, prefix + '公共贡献'));
                break;
            }
            case 'rates': {
                const rates = object(entry);
                keys(rates, ['upload', 'download']);
                result[prefix + '上传速率'] = rate(rates.upload);
                result[prefix + '下载速率'] = rate(rates.download);
                break;
            }
            case 'override': result[prefix] = entry === null ? '默认' : quantity(entry); break;
            case 'budget': result[prefix] = exactBytes(quantity(entry)); break;
            case 'number': result[prefix] = quantity(entry); break;
        }
    }
    return result;
}

export type Filters = {category: string; type: string; from: string; to: string; user: string; limit: number};
export function defaultFilters(): Filters {
    return {category: '', type: '', from: '', to: '', user: '', limit: 50};
}

function midnight(day: string, next: boolean) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return invalid();
    timestamp(day + 'T00:00:00.000000Z');
    const date = new Date(day + 'T00:00:00');
    if (next) date.setDate(date.getDate() + 1);
    return timestamp(date.toISOString().replace('Z', '000Z'));
}

export function activityQuery(scope: Scope, filters: Filters) {
    const {category, type, from, to, user, limit} = filters;
    const types = catalog(scope);
    if (category && !Object.values(types).some(([c]) => c === category)) return invalid();
    if (type && !Object.hasOwn(types, type)) return invalid();
    if (type && category && types[type]![0] !== category) return invalid();
    if (user && scope !== 'audit') return invalid();
    const start = from && midnight(from, false), end = to && midnight(to, true);
    if (start && end && start >= end) return invalid();
    const query = new URLSearchParams(pageQuery(limit));
    if (category) query.set('category', category);
    if (type) query.set('type', type);
    if (start) query.set('from', start);
    if (end) query.set('to', end);
    if (user) query.set('user_id', id(user));
    return query;
}

export interface Activity {
    id: string;
    time: string;
    category: string;
    label: string;
    fields: Fields;
    operator?: {actor: string; actorId: string | null; subjectId: string | null};
}

function event(value: unknown, scope: Scope, query: URLSearchParams): Activity {
    const raw = object(value);
    keys(raw, ['event_id', 'occurred_at', 'category', 'type', 'details',
        ...(scope === 'audit' ? ['actor','actor_id','subject_id'] : [])]);
    const [category, label, kind] = lookup(catalog(scope), raw.type);
    const time = timestamp(raw.occurred_at);
    if (raw.category !== category || typeof raw.event_id !== 'string' || !/^[1-6]-[1-9]\d{0,18}$/u.test(raw.event_id) ||
        (query.has('type') && raw.type !== query.get('type')) || (query.has('category') && category !== query.get('category')) ||
        (query.has('from') && time < query.get('from')!) || (query.has('to') && time >= query.get('to')!)) return invalid();
    const row: Activity = {id: raw.event_id, time, category: categories[category], label, fields: details(kind, raw.details)};
    if (scope === 'audit') {
        const actorId = raw.actor_id === null ? null : id(raw.actor_id);
        const subjectId = raw.subject_id === null ? null : id(raw.subject_id);
        if (query.has('user_id') && ![actorId, subjectId].includes(query.get('user_id'))) return invalid();
        row.operator = {actor: lookup(actors, raw.actor), actorId, subjectId};
    }
    return row;
}

const cursorPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u;
export function activityPage(value: unknown, scope: Scope, query: URLSearchParams) {
    const result = page(value, item => event(item, scope, query));
    if (result.items.length > Number(query.get('limit')) || new Set(result.items.map(item => item.id)).size !== result.items.length ||
        (result.next_cursor && (!cursorPattern.test(result.next_cursor) || result.next_cursor === query.get('cursor')))) return invalid();
    return result;
}

export function readActivity(client: ApiClient, scope: Scope, filters: Filters, cursor: string | undefined, signal: AbortSignal) {
    const path = scope === 'audit' ? 'admin/audit-events' : scope === 'self' ? 'users/me/security-events'
        : 'admin/users/' + id(scope.user) + '/security-events';
    const query = activityQuery(scope, filters);
    if (cursor !== undefined) {
        if (cursor.length > 2048 || !cursorPattern.test(cursor)) return invalid();
        query.set('cursor', cursor);
    }
    return client.request('/api/v1/' + path + '?' + query, {
        status: 200, signal, decode: value => activityPage(value, scope, query)
    });
}
