import type {AdminApi} from './api.ts';
import {inputInteger, inputQuantity, type QuotaTarget} from './protocol.ts';
import {rateText, type Direction} from './policies.ts';
import {formatBytes} from '../components/quantity.ts';
import {ApiError, describeFailure} from '../api/errors.ts';

type Snapshot = {etag: string; values: string[]; hint: string};
type Section = {
    title: string;
    labels: string[];
    kind: 'quota' | 'concurrency' | 'rates';
    load: (change?: {etag: string; values: string[]}) => Promise<Snapshot>;
};
export type Resource = Section & {current: Snapshot; draft: string[]; status: string; blocked?: boolean};

function quotaSection(api: AdminApi, target: QuotaTarget, title: string, signal: AbortSignal): Section {
    return {
        title, kind: 'quota', labels: ['字节上限', '节点上限'],
        async load(change) {
            const result = change
                ? await api.setQuota({space_id: target.space, user_id: target.user, etag: change.etag}, change.values[0]!, change.values[1]!)
                : await api.quota(target, signal);
            const {used, reserved, limit} = result.quota;
            return {
                etag: result.etag, values: [limit.bytes, limit.nodes],
                hint: `已用 ${formatBytes(used.bytes)} / ${used.nodes} 个节点，预留 ${formatBytes(reserved.bytes)} / ${reserved.nodes} 个节点`
            };
        }
    };
}

function concurrencySection(api: AdminApi, user: string, direction: Direction, signal: AbortSignal): Section {
    const title = direction === 'upload' ? '上传并发' : '下载并发';
    return {
        title, kind: 'concurrency', labels: [title],
        async load(change) {
            const policy = await api.concurrency(user, direction, signal, change && {
                etag: change.etag, override: change.values[0] ? Number(change.values[0]) : null
            });
            return {
                etag: policy.etag, values: [String(policy.override ?? '')],
                hint: `默认 ${policy.base}，实例上限 ${policy.max}，当前生效 ${policy.effective}`
            };
        }
    };
}

function rateSection(api: AdminApi, user: string | null, signal: AbortSignal): Section {
    return {
        title: user ? '账户速率' : '用户默认速率', kind: 'rates', labels: ['上传速率', '下载速率'],
        async load(change) {
            const rate = (v: string) => v === '' ? null : Number(v);
            const policy = await api.rates(user, signal, change && {
                etag: change.etag,
                override: {upload_kib_s: rate(change.values[0]!), download_kib_s: rate(change.values[1]!)}
            });
            const {base, effective, override} = policy;
            const pair = (v: typeof base) => `上传 ${rateText(v.upload_kib_s)}，下载 ${rateText(v.download_kib_s)}`;
            return {
                etag: policy.etag, values: [String(override.upload_kib_s ?? ''), String(override.download_kib_s ?? '')],
                hint: `${user ? '默认' : '启动配置'}：${pair(base)}。当前生效：${pair(effective)}`
            };
        }
    };
}

export async function loadResources(api: AdminApi, user: string | null, signal: AbortSignal) {
    const sections: Section[] = [];
    if (user) {
        const detail = await api.user(user, signal);
        const space = await api.publicSpace(signal);
        sections.push(quotaSection(api, {space: detail.private_space_id, user: null}, '个人空间配额', signal),
            quotaSection(api, {space, user}, '公共空间贡献配额', signal),
            concurrencySection(api, user, 'upload', signal), concurrencySection(api, user, 'download', signal));
    }
    sections.push(rateSection(api, user, signal));
    const resources: Resource[] = [];
    for (const section of sections) {
        signal.throwIfAborted();
        const current = await section.load();
        resources.push({...section, current, draft: [...current.values], status: ''});
    }
    return resources;
}

export function changed(section: Resource) {
    return section.draft.some((value, index) => value !== section.current.values[index]);
}

export async function saveResources(sections: Resource[], signal: AbortSignal) {
    const pending = sections.filter(changed);
    for (const section of pending) {
        section.status = '未提交';
        for (const value of section.draft) {
            if (section.kind === 'quota') inputQuantity(value);
            else if (value !== '' && !(section.kind === 'rates' && value === '0'))
                inputInteger(value, section.kind === 'rates' ? 1048576 : 16);
        }
    }
    for (const section of pending) {
        signal.throwIfAborted();
        try {
            section.current = await section.load({etag: section.current.etag, values: [...section.draft]});
            section.status = '已保存';
        } catch (error) {
            signal.throwIfAborted();
            section.status = '未保存';
            if (error instanceof ApiError && (error.status === 412 || error.kind === 'unknown')) {
                section.blocked = true;
                section.status = '核对失败，请重新打开';
                section.current = await section.load();
                section.blocked = false;
                section.status = '已读取最新值，请核对';
                section.draft = [...section.current.values];
            }
            const reason = error instanceof ApiError && error.code === 'QUOTA_EXCEEDED'
                ? '配额上限低于当前已用加预留。' : describeFailure(error);
            return section.title + '：' + reason;
        }
    }
    return '';
}
