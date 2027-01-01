import {ElNotification} from 'element-plus';
import 'element-plus/es/components/notification/style/css';

export type NoticeKind = 'success' | 'error' | 'warning' | 'info';
const active: ReturnType<typeof ElNotification>[] = [];

export function notify(message: string, type: NoticeKind = 'info', persistent = false): void {
    if (active.length >= 3) active.shift()!.close();
    const notification = ElNotification({
        message,
        type,
        duration: persistent ? 0 : 4500,
        showClose: !persistent,
        customClass: 'anof-notification',
        position: 'top-right',
        // A long list can scroll the topbar off screen before a full-screen preview opens.
        offset: document.querySelector<HTMLElement>('.topbar')?.offsetHeight ?? 60,
        onClose: () => {
            const index = active.indexOf(notification);
            if (index >= 0) active.splice(index, 1);
        }
    });
    active.push(notification);
}

export function clearNotifications(): void {
    for (const notification of active.splice(0)) notification.close();
}
