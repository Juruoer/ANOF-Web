import {batchNotice, type BatchResult} from './batchNotice.ts';
import type {ApiClient} from './client.ts';
import {id, invalid, keys, object} from './decode.ts';
import {ApiError, describeFailure} from './errors.ts';

type Receipt = {id: string; outcome: 'SUCCEEDED'} |
    {id: string; outcome: 'UNKNOWN' | 'NOT_EXECUTED' | 'REJECTED'; code: string};

export function validateSelection<T extends {id: string}>(items: readonly T[], page: readonly T[]) {
    if (!items.length || items.length > 100 || new Set(items.map(item => item.id)).size !== items.length ||
        items.some(item => !page.includes(item))) throw new ApiError('local');
}

// The wire decoder has already verified the IDs, count and order of all receipts.
export async function selectionReport<T extends {id: string}>(
    action: string, rows: readonly T[], name: (row: T) => string, skipped: ReadonlyMap<string, string>,
    send: (eligible: T[]) => Promise<readonly Receipt[]>, inspect: (row: T) => Promise<string>, signal: AbortSignal
): Promise<string> {
    signal.throwIfAborted();
    const eligible = rows.filter(row => !skipped.has(row.id));
    const results: BatchResult[] = [];
    for (const row of rows) {
        const reason = skipped.get(row.id);
        if (reason !== undefined) results.push({outcome: 'SKIPPED', name: name(row), reason});
    }
    let receipts: readonly Receipt[] = [];
    if (eligible.length) {
        try {
            receipts = await send(eligible);
        } catch (error) {
            if (error instanceof ApiError && error.kind === 'unknown') {
                receipts = eligible.map(row => ({id: row.id, outcome: 'UNKNOWN', code: 'COMMIT_OUTCOME_UNKNOWN'}));
            } else {
                const outcome = error instanceof ApiError && error.kind === 'rejected' ? 'REJECTED' : 'NOT_SENT';
                const reason = describeFailure(error);
                results.push(...eligible.map((): BatchResult => ({outcome, reason})));
            }
        }
    }
    for (const [index, receipt] of receipts.entries()) {
        signal.throwIfAborted();
        let message: string;
        switch (receipt.outcome) {
            case 'SUCCEEDED': results.push({outcome: receipt.outcome}); continue;
            case 'REJECTED':
                message = describeFailure(new ApiError('rejected', 0, receipt.code));
                break;
            case 'NOT_EXECUTED': message = `未执行：${stopReasons[receipt.code] ?? receipt.code}。`; break;
            case 'UNKNOWN':
                try {
                    message = '操作结果未知。' + await inspect(eligible[index]!);
                } catch {
                    message = '操作结果未知。当前状态也未能核实。';
                }
                break;
        }
        results.push({outcome: receipt.outcome, name: name(eligible[index]!), reason: message});
    }
    signal.throwIfAborted();
    return batchNotice(action, results);
}

const rejectedCodes = new Set([
    'INVALID_ARGUMENT', 'INVALID_NAME', 'UNAUTHENTICATED', 'FORBIDDEN', 'PRECONDITION_FAILED',
    'NOT_FOUND', 'PARENT_NOT_DIRECTORY', 'DEPTH_LIMIT_EXCEEDED', 'NAME_CONFLICT', 'QUOTA_EXCEEDED',
    'CONCURRENT_MODIFICATION', 'CROSS_SPACE_MOVE', 'DIRECTORY_CYCLE', 'TREE_LIMIT_EXCEEDED',
    'NODE_LIMIT_REACHED', 'RESTORE_TARGET_UNAVAILABLE', 'STORAGE_FULL', 'TEMPORARILY_UNAVAILABLE',
    'INTEGRITY_ERROR', 'INTERNAL_ERROR', 'QUERY_LIMIT_EXCEEDED'
]);
export const stopReasons: Readonly<Record<string, string>> = {
    AUTHORIZATION_CHANGED: '权限发生变化', BUDGET_EXCEEDED: '执行预算已用尽',
    SERVICE_UNAVAILABLE: '服务暂不可用', COMMIT_OUTCOME_UNKNOWN: '前项提交结果未知'
};

export function plainSuccess(row: Record<string, unknown>) {
    keys(row, ['id', 'outcome']);
    return {};
}

export function postBatch<K extends string, T extends object>(
    client: ApiClient, path: string, targetKey: K, items: ReadonlyArray<Record<K, string>>,
    success: (row: Record<string, unknown>, target: string, index: number) => T,
    fields: {parent_id?: string; current_password?: string} = {},
    allowedRejections: ReadonlySet<string> = rejectedCodes,
    signal?: AbortSignal
) {
    if (!items.length || items.length > 100) throw new ApiError('local');
    const targets = items.map(item => id(item[targetKey]));
    if (new Set(targets).size !== targets.length) throw new ApiError('local');
    return client.request(path, {
        method: 'POST', status: 200, responseLimit: 65536, ...(signal ? {signal} : {}), body: {...fields, items},
        decode: value => {
            const reply = object(value);
            keys(reply, ['items']);
            if (!Array.isArray(reply.items) || reply.items.length !== targets.length) return invalid();
            let stopped = false;
            return reply.items.map((item: unknown, index: number) => {
                const row = object(item), target = targets[index]!;
                if (row.id !== target || (stopped && row.outcome !== 'NOT_EXECUTED')) return invalid();
                if (row.outcome === 'SUCCEEDED') {
                    return {id: target, outcome: row.outcome, ...success(row, target, index)} as const;
                }
                keys(row, ['id', 'outcome', 'code']);
                const {outcome, code} = row;
                if (typeof code !== 'string') return invalid();
                switch (outcome) {
                    case 'REJECTED':
                        if (!allowedRejections.has(code)) return invalid();
                        break;
                    case 'UNKNOWN':
                        if (code !== 'COMMIT_OUTCOME_UNKNOWN') return invalid();
                        stopped = true;
                        break;
                    case 'NOT_EXECUTED':
                        if (!Object.hasOwn(stopReasons, code)) return invalid();
                        stopped = true;
                        break;
                    default: return invalid();
                }
                return {id: target, outcome, code} as const;
            });
        }
    });
}
