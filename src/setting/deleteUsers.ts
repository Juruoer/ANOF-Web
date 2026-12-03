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
    async function reconcile(rows: AdminUser[], message: string) {
        const lines: string[] = [];
        for (const {user} of rows) {
            signal.throwIfAborted();
            lines.push(`${user.login}：${message}，${await checkTask(api, user.id, signal)}`);
        }
        return lines.join('\n');
    }

    try {
        if (!bulk) {
            const target = targets[0]!;
            await api.deleteUser(target, password);
            return `${target.user.login}：注销申请已受理。`;
        }
        const items = await api.deleteUsers(targets, password);
        const lines: string[] = [];
        for (const [index, item] of items.entries()) {
            const target = targets[index]!;
            if (item.outcome === 'UNKNOWN' || (item.outcome === 'REJECTED' && item.code === 'PRECONDITION_FAILED')) {
                lines.push(await reconcile([target], item.outcome === 'UNKNOWN' ? '提交结果未知' : '资料版本已变化'));
            } else {
                let message = '注销申请已受理';
                if (item.outcome === 'NOT_EXECUTED') message = `未执行（${item.code}）`;
                if (item.outcome === 'REJECTED') message = describeFailure(new ApiError('rejected', 0, item.code));
                lines.push(`${target.user.login}：${message}`);
            }
        }
        return lines.join('\n');
    } catch (error) {
        if (error instanceof ApiError && (error.kind === 'unknown' || error.status === 412))
            return reconcile(targets, error.kind === 'unknown' ? '提交结果未知' : '资料版本已变化');
        return deletionFailure(error);
    }
}
