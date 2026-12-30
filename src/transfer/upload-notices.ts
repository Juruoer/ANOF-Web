export type UploadNoticeKind = 'success' | 'error' | 'warning';
export type UploadOutcome = UploadNoticeKind | 'conflict';

// Keep only the first filename and a counter per outcome in each fixed window.
export function createUploadNotices(show: (message: string, kind: UploadNoticeKind) => void) {
    const groups = new Map<UploadOutcome, { name: string; count: number }>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    return {
        add(name: string, kind: UploadOutcome) {
            const group = groups.get(kind);
            if (group) group.count++; else groups.set(kind, {name, count: 1});
            timer ??= setTimeout(() => {
                timer = undefined;
                for (const [kind, {name, count}] of groups) {
                    if (kind === 'conflict') {
                        show(count === 1 ? `文件 ${name} 名称冲突，请在上传面板中修改`
                            : `${name} 等多个文件命名冲突，请在上传面板中修改`, 'warning');
                        continue;
                    }
                    const message = kind === 'success' ? '上传完成' : kind === 'error' ? '上传失败' : '上传中断，请核对后继续';
                    show(`${name}${count > 1 ? ` 等 ${count} 个文件` : ''}${message}`, kind);
                }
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
