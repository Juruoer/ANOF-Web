import {postBatch, stopReasons} from '../api/batch.ts';
import {batchNotice, type BatchResult} from '../api/batchNotice.ts';
import {id, invalid, keys} from '../api/decode.ts';
import {ApiError, describeFailure} from '../api/errors.ts';
import type {DriveApi} from '../drive/api.ts';
import type {Node} from '../drive/protocol.ts';
import type {SharedNode} from './access.ts';

const rejections = new Set([
    'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'PARENT_NOT_DIRECTORY', 'DIRECTORY_CYCLE',
    'DEPTH_LIMIT_EXCEEDED', 'TREE_LIMIT_EXCEEDED', 'CONCURRENT_MODIFICATION', 'NAME_CONFLICT',
    'QUOTA_EXCEEDED', 'NODE_LIMIT_REACHED', 'STORAGE_FULL', 'TEMPORARILY_UNAVAILABLE',
    'QUERY_LIMIT_EXCEEDED', 'INTERNAL_ERROR', 'INTEGRITY_ERROR'
]);

function reason(code: string) {
    switch (code) {
        case 'NAME_CONFLICT': return '目标已有同名项目，请选择其他目录。';
        case 'NOT_FOUND': return '分享、所选项目或目标目录已不可用，请重新核对。';
        case 'TREE_LIMIT_EXCEEDED': return '所选内容展开后超过 1,000 个节点，请减少选择。';
        case 'QUOTA_EXCEEDED': return '个人空间的容量或节点额度不足。';
        case 'CONCURRENT_MODIFICATION': return '项目已发生变化，请刷新后核对。';
        default: return describeFailure(new ApiError('rejected', 0, code));
    }
}

export async function saveShared(drive: DriveApi, shareId: string, parent: Node, nodes: readonly SharedNode[], signal: AbortSignal) {
    const sources = new Set(nodes.map(node => node.id));
    const copies = new Set<string>();
    const saved = new Set<string>();
    let uncertain = false;
    let message: string;
    try {
        const receipts = await postBatch(drive.client, '/api/v1/shared/' + id(shareId) + '/save', 'node_id',
            nodes.map(node => ({node_id: node.id})), row => {
                keys(row, ['id', 'outcome', 'result_node_id']);
                const copy = id(row.result_node_id);
                if (copy === parent.id || sources.has(copy) || copies.has(copy)) return invalid();
                copies.add(copy);
                return {copy};
            }, {parent_id: id(parent.id)}, rejections, signal);
        const results = receipts.map((item, index): BatchResult => {
            const {outcome} = item;
            const name = nodes[index]!.name;
            switch (outcome) {
                case 'SUCCEEDED':
                    saved.add(item.id);
                    return {outcome};
                case 'REJECTED': return {outcome, name, reason: reason(item.code)};
                case 'NOT_EXECUTED': return {outcome, name, reason: stopReasons[item.code]!};
                case 'UNKNOWN':
                    uncertain = true;
                    return {outcome, name, reason: '请检查目标目录，不要重复保存。'};
            }
        });
        message = batchNotice('保存到我的云盘', results);
    } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof ApiError)) throw error;
        // A validated 507 STORAGE_FULL is a whole-request preflight rejection.
        if (error.status === 507 && error.code === 'STORAGE_FULL') message = reason(error.code);
        else if (error.kind === 'unknown') {
            uncertain = true;
            message = '保存结果未知，请检查目标目录，不要重复保存。';
        } else message = error.kind === 'rejected' ? reason(error.code) : describeFailure(error);
    }

    signal.throwIfAborted();
    let quota;
    let refreshed = false;
    if (saved.size || uncertain) {
        // The target may already contain a namesake. Only receipts prove successful copies.
        const [listing, spaces] = await Promise.allSettled([drive.children(parent, undefined, signal), drive.spaces(signal)]);
        signal.throwIfAborted();
        if (spaces.status === 'fulfilled') quota = spaces.value.find(space => space.kind === 'private')?.quota;
        refreshed = listing.status === 'fulfilled' && !!quota;
        if (!refreshed) message += '\n未能刷新目标目录或个人额度，请稍后核对。';
    }
    return {saved, quota, message, successful: saved.size === nodes.length && refreshed};
}
