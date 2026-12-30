import {stopReasons} from '../api/batch.ts';
import {batchNotice, type BatchResult} from '../api/batchNotice.ts';
import {ApiError, describeFailure} from '../api/errors.ts';
import {deletionFailure} from '../auth/deletion.ts';
import type {AdminApi} from './api.ts';
import type {AdminUser} from './protocol.ts';

async function checkTask(api: AdminApi, target: string, signal: AbortSignal) {
    try {
        const task = await api.deletion(target, signal);
        return {PROCESSING: '任务正在清理', BLOCKED: '任务清理受阻', COMPLETED: '任务已完成'}[task.state];
    } catch (error) {
        if (error instanceof ApiError && error.status === 404) return '尚未查到任务，请刷新用户资料后重新确认';
        return '未能核对注销任务';
    }
}

export async function submitUserDeletions(api: AdminApi, targets: AdminUser[], bulk: boolean, password: string, signal: AbortSignal) {
    const results: BatchResult[] = [];
    async function reconcile({user}: AdminUser, unknown: boolean) {
        signal.throwIfAborted();
        const task = await checkTask(api, user.id, signal);
        signal.throwIfAborted();
        results.push({
            name: user.login, outcome: unknown ? 'UNKNOWN' : 'REJECTED',
            reason: (unknown ? '提交结果未知，' : '资料版本已变化，') + task
        });
    }

    try {
        if (!bulk) {
            const target = targets[0]!;
            await api.deleteUser(target, password);
            return `${target.user.login}：注销申请已受理。`;
        }
        const items = await api.deleteUsers(targets, password);
        for (const [index, item] of items.entries()) {
            const target = targets[index]!;
            const name = target.user.login;
            if (item.outcome === 'UNKNOWN' || (item.outcome === 'REJECTED' && item.code === 'PRECONDITION_FAILED')) {
                await reconcile(target, item.outcome === 'UNKNOWN');
            } else if (item.outcome === 'REJECTED') {
                results.push({name, outcome: item.outcome, reason: describeFailure(new ApiError('rejected', 0, item.code))});
            } else if (item.outcome === 'NOT_EXECUTED') {
                results.push({name, outcome: item.outcome, reason: stopReasons[item.code] ?? '未执行'});
            } else results.push({outcome: 'SUCCEEDED'});
        }
    } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof ApiError) || (error.kind !== 'unknown' && error.status !== 412))
            return deletionFailure(error);
        for (const target of targets) await reconcile(target, error.kind === 'unknown');
    }
    return batchNotice('注销用户', results, '已受理');
}
