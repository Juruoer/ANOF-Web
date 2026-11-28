import {notify} from '../components/notifications.ts';

export function requestDownload(nodeId: string): void {
    const anchor = document.createElement('a');
    anchor.href = `/api/v1/nodes/${nodeId}/content`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
}

export function downloadFile(nodeId: string): void {
    requestDownload(nodeId);
    notify('下载请求已交给浏览器。');
}
