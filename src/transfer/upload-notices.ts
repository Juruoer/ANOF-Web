export type UploadNoticeKind = 'success' | 'error' | 'warning';

// One fixed window and three counters; filenames are not accumulated in an unbounded queue.
export function createUploadNotices(show: (message: string, kind: UploadNoticeKind) => void) {
    const groups = new Map<UploadNoticeKind, { name: string; count: number }>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    return {
        add(name: string, kind: UploadNoticeKind) {
            const group = groups.get(kind);
            if (group) group.count++; else groups.set(kind, {name, count: 1});
            timer ??= setTimeout(() => {
                timer = undefined;
                for (const [kind, {
                    name,
                    count
                }] of groups) show(`${name}${count > 1 ? ` 等 ${count} 个文件` : ''}${kind === 'success' ? '上传完成' : kind === 'error' ? '上传失败' : '上传中断，请核对后继续'}`, kind);
                groups.clear();
            }, 500);
        },
        clear() {
            clearTimeout(timer);
            timer = undefined;
            groups.clear();
        },
    };
}
