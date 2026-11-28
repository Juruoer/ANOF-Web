import {ApiError, describeFailure} from './errors.ts';

export class BatchSkip extends Error {
}

export interface BatchResult {
    name: string;
    message: string
}

export async function runBatch<T extends {
    id: string
}>(items: readonly T[], name: (item: T) => string, action: (item: T) => Promise<unknown>, alive: () => boolean = () => true): Promise<BatchResult[]> {
    if (!items.length || items.length > 100 || new Set(items.map(i => i.id)).size !== items.length) throw new ApiError('local');
    const results: BatchResult[] = [];
    let stopped = false;
    for (const item of items) {
        if (!alive()) break;
        if (stopped) {
            results.push({name: name(item), message: '跳过：身份或操作状态待核实。'});
            continue;
        }
        try {
            await action(item);
            results.push({name: name(item), message: '操作已确认。'});
        } catch (error) {
            results.push({
                name: name(item),
                message: error instanceof BatchSkip ? error.message : describeFailure(error)
            });
            if (error instanceof ApiError && (['busy', 'stale', 'cancelled'].includes(error.kind) || error.status === 401)) stopped = true;
        }
    }
    return results;
}
