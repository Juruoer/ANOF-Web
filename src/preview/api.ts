import {decimal, id, invalid} from '../api/decode.ts';
import {checkImage, ImageError, IMAGE_LIMIT} from './image.ts';
import {ApiError} from '../api/errors.ts';

export const TEXT_LIMIT = 2 * 1024 * 1024;
export const TEXT_CHUNK = 256 * 1024;
const formats = new Set(['text/plain', 'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'audio/mpeg', 'audio/wav', 'audio/flac', 'audio/ogg', 'audio/mp4', 'video/mp4', 'video/webm']);

export function previewPath(node: string, share?: string) {
    const scope = share === undefined ? '' : '/shared/' + id(share);
    return '/api/v1' + scope + '/nodes/' + id(node) + '/preview';
}

export type Preview = {url: string; type: string; length: bigint; etag: string};

async function request(url: string, signal: AbortSignal, headers?: Record<string, string>) {
    const response = await fetch(url, {
        method: headers ? 'GET' : 'HEAD', credentials: 'same-origin', mode: 'same-origin',
        redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), ...(headers ? {headers} : {})
    });
    if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new ApiError('rejected', response.status);
    }
    return response;
}

export async function inspectPreview(url: string, size: string, signal: AbortSignal): Promise<Preview> {
    const {headers, status} = await request(url, signal);
    signal.throwIfAborted();
    const type = headers.get('Content-Type'), etag = headers.get('ETag');
    if (status !== 200 || !type || !formats.has(type) || !etag || !/^"sha256-[a-f0-9]{64}"$/u.test(etag) ||
        headers.get('Content-Disposition') !== 'inline' || headers.get('Content-Length') !== size) return invalid();
    return {url, type, length: BigInt(decimal(size, 1099511627776n)), etag};
}

// The buffer is bounded even if a proxy ignores Range. A full response replaces any prior prefix.
async function readPrefix(meta: Preview, limit: number, chunk: number, signal: AbortSignal) {
    const truncated = meta.length > BigInt(limit);
    const bytes = new Uint8Array(truncated ? limit : Number(meta.length));
    let offset = 0;
    while (offset < bytes.length) {
        signal.throwIfAborted();
        const end = Math.min(offset + chunk, bytes.length);
        const response = await request(meta.url, signal, {
            Range: `bytes=${offset}-${end - 1}`, 'If-Match': meta.etag
        });
        const {headers, status} = response;
        const reader = response.body?.getReader();
        if (!reader) return invalid();
        try {
            if (headers.get('ETag') !== meta.etag || headers.get('Content-Type') !== meta.type ||
                headers.get('Content-Disposition') !== 'inline') return invalid();
            if (status === 206) {
                if (headers.get('Content-Range') !== `bytes ${offset}-${end - 1}/${meta.length}` ||
                    headers.get('Content-Length') !== String(end - offset)) return invalid();
            } else if (status === 200 && headers.get('Content-Length') === String(meta.length) && !headers.has('Content-Range')) {
                offset = 0;
            } else return invalid();
            const to = status === 200 ? bytes.length : end;
            const cut = status === 200 && truncated;
            while (true) {
                const {done, value} = await reader.read();
                signal.throwIfAborted();
                if (done) break;
                if (!cut && value.length > to - offset) return invalid();
                const part = value.subarray(0, to - offset);
                bytes.set(part, offset);
                offset += part.length;
                if (cut && offset === to) break;
            }
            if (offset !== to) return invalid();
        } finally {
            void reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }
    return {bytes, truncated};
}

export async function readImage(meta: Preview, signal: AbortSignal) {
    if (!meta.type.startsWith('image/')) return invalid();
    if (meta.length > BigInt(IMAGE_LIMIT)) throw new ImageError('该文件大小超出 20 MiB 图片预览限制。');
    const {bytes} = await readPrefix(meta, IMAGE_LIMIT, 1024 * 1024, signal);
    checkImage(bytes, meta.type);
    return new Blob([bytes], {type: meta.type});
}

export async function coverPrefix(meta: Preview, signal: AbortSignal) {
    if (!['audio/flac', 'audio/mpeg', 'audio/mp4'].includes(meta.type)) return;
    const limit = meta.type === 'audio/mpeg' ? 32768 : 512 * 1024;
    return (await readPrefix(meta, limit, limit, signal)).bytes;
}

export async function readText(meta: Preview, signal: AbortSignal) {
    if (meta.type !== 'text/plain') return invalid();
    const {bytes, truncated} = await readPrefix(meta, TEXT_LIMIT, TEXT_CHUNK, signal);
    // One decode across all ranges. Do not flush an incomplete character at the preview boundary.
    try {
        return {text: new TextDecoder('utf-8', {fatal: true}).decode(bytes, {stream: truncated}), truncated};
    } catch {
        throw new ApiError('protocol', 0, 'INVALID_TEXT');
    }
}
