import {decimal, id, invalid} from '../api/decode.ts';
import {checkImage, ImageError, IMAGE_LIMIT} from './image.ts';
import {ApiError} from '../api/errors.ts';
import type {Capabilities} from '../server/protocol.ts';

export const TEXT_LIMIT = 2 * 1024 * 1024;
export const TEXT_CHUNK = 256 * 1024;
const formats = new Set(['text/plain', 'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'audio/mpeg', 'audio/wav', 'audio/flac', 'audio/ogg', 'audio/mp4', 'video/mp4', 'video/webm', 'video/quicktime']);

export function previewPath(node: string, share?: string) {
    const scope = share === undefined ? '' : '/shared/' + id(share);
    return '/api/v1' + scope + '/nodes/' + id(node) + '/preview';
}

type Format = {type: string; charset?: 'utf-16'};
export type Preview = Format & {url: string; length: bigint; etag: string};

function format(headers: Headers): Format {
    const raw = headers.get('Content-Type')?.toLowerCase();
    if (!raw) return invalid();
    if (formats.has(raw)) return {type: raw};
    if (/^text\/plain[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-16|"utf-16")$/u.test(raw))
        return {type: 'text/plain', charset: 'utf-16'};
    return invalid();
}

export function previewEnabled(meta: Preview, capabilities: Capabilities) {
    return capabilities.preview && (!meta.charset || capabilities.preview_utf16)
        && (meta.type !== 'video/quicktime' || capabilities.preview_quicktime);
}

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
    const etag = headers.get('ETag');
    if (status !== 200 || !etag || !/^"sha256-[a-f0-9]{64}"$/u.test(etag) ||
        headers.get('Content-Disposition') !== 'inline' || headers.get('Content-Length') !== size) return invalid();
    return {url, ...format(headers), length: BigInt(decimal(size, 1099511627776n)), etag};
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
            const {type, charset} = format(headers);
            if (headers.get('ETag') !== meta.etag || type !== meta.type || charset !== meta.charset ||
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

// HEAD does not participate in download admission. Check one byte with the original validator.
export async function probeMedia(meta: Preview, signal: AbortSignal) {
    if (!meta.type.startsWith('audio/') && !meta.type.startsWith('video/')) return invalid();
    await readPrefix(meta, 1, 1, signal);
}

export async function coverPrefix(meta: Preview, signal: AbortSignal) {
    if (!['audio/flac', 'audio/mpeg', 'audio/mp4'].includes(meta.type)) return;
    const limit = meta.type === 'audio/mpeg' ? 32768 : 512 * 1024;
    return (await readPrefix(meta, limit, limit, signal)).bytes;
}

export async function readText(meta: Preview, signal: AbortSignal) {
    if (meta.type !== 'text/plain') return invalid();
    if (meta.charset && (meta.length < 2n || meta.length % 2n !== 0n))
        throw new ApiError('protocol', 0, 'INVALID_TEXT');
    const {bytes, truncated} = await readPrefix(meta, TEXT_LIMIT, TEXT_CHUNK, signal);
    let encoding = 'utf-8';
    if (meta.charset === 'utf-16') {
        if (bytes[0] === 0xff && bytes[1] === 0xfe && !(bytes[2] === 0 && bytes[3] === 0)) encoding = 'utf-16le';
        else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
        else throw new ApiError('protocol', 0, 'INVALID_TEXT');
    }
    // One decode across all ranges. Do not flush an incomplete character at the preview boundary.
    try {
        return {text: new TextDecoder(encoding, {fatal: true}).decode(bytes, {stream: truncated}), truncated};
    } catch {
        throw new ApiError('protocol', 0, 'INVALID_TEXT');
    }
}
