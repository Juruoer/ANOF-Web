const labels = {
    SUCCEEDED: '成功', REJECTED: '拒绝', FAILED: '失败', UNKNOWN: '结果未知',
    NOT_EXECUTED: '未执行', NOT_SENT: '未发送', SKIPPED: '跳过'
};

export type BatchResult = {outcome: keyof typeof labels; name?: string; reason?: string};

export function batchNotice(action: string, results: readonly BatchResult[], success = '成功') {
    const counts = new Map<BatchResult['outcome'], number>();
    for (const {outcome} of results) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
    const summary = Object.entries({...labels, SUCCEEDED: success})
        .flatMap(([key, label]) => {
            const count = counts.get(key as BatchResult['outcome']);
            return count ? [`${label} ${count} 项`] : [];
        }).join('，');

    // Keep the notice bounded, even for a full page of distinct errors.
    const details: string[] = [];
    for (const kind of ['UNKNOWN', 'REJECTED', 'FAILED', 'NOT_SENT', 'NOT_EXECUTED', 'SKIPPED']) {
        const item = results.find(result => result.outcome === kind && result.reason);
        if (!item?.reason) continue;
        const chars = Array.from(item.name ?? '');
        const name = chars.length > 24 ? chars.slice(0, 23).join('') + '…' : item.name;
        details.push(name ? `${name}：${item.reason}` : item.reason);
        if (details.length === 2) break;
    }
    return [`${action}：${summary}。`, ...details].join('\n');
}
