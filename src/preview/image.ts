export const IMAGE_LIMIT = 20 * 1024 * 1024;
export const PIXEL_LIMIT = 25_000_000;

export class ImageError extends Error {}

// Check the encoded canvas before handing data to the browser. Charge animated
// frames at canvas size because the decoder may retain composited frames.
export function checkImage(bytes: Uint8Array, type: string, pixels = PIXEL_LIMIT) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    function bad(): never { throw new ImageError('图片数据无效或浏览器无法解码。'); }
    function requireBytes(i: number, n: number) {
        if (i < 0 || i + n > bytes.length) bad();
    }
    function u8(i: number) {
        requireBytes(i, 1);
        return bytes[i]!;
    }
    function word(i: number, little = false) {
        requireBytes(i, 2);
        return view.getUint16(i, little);
    }
    function uint(i: number, little = false) {
        requireBytes(i, 4);
        return view.getUint32(i, little);
    }
    function tag(i: number, value: string) {
        for (let j = 0; j < value.length; j++) {
            if (bytes[i+j] !== value.charCodeAt(j)) return false;
        }
        return true;
    }
    function dimensions(width: number, height: number, frames = 1) {
        if (!width || !height || !frames) bad();
        if (width * height > pixels) throw new ImageError('该图片分辨率超出预览限制。');
        if (frames > 500 || width * height * frames > pixels) throw new ImageError('该图片的动画帧总量超出预览限制。');
        return {width, height};
    }
    if (type === 'image/jpeg' && word(0) === 0xffd8) {
        let offset = 2;
        while (u8(offset++) === 0xff) {
            while (u8(offset) === 0xff) offset++;
            const marker = u8(offset++), length = word(offset);
            if (length < 2 || marker === 0xda) bad();
            requireBytes(offset, length);
            if (marker >= 0xc0 && marker <= 0xc2) {
                if (length < 11) bad();
                return dimensions(word(offset + 5), word(offset + 3));
            }
            offset += length;
        }
    }
    if (type === 'image/png' && tag(0, '\x89PNG\r\n\x1a\n') && uint(8) === 13 && tag(12, 'IHDR')) {
        const width = uint(16), height = uint(20);
        let frames = 0, declared = 1;
        for (let p = 33; p < bytes.length;) {
            const n = uint(p);
            requireBytes(p, n + 12);
            if (tag(p + 4, 'acTL')) {
                if (n !== 8 || !uint(p + 8)) bad();
                declared = uint(p + 8);
            }
            if (tag(p + 4, 'fcTL')) {
                if (n !== 26 || uint(p + 12) + uint(p + 20) > width ||
                    uint(p + 16) + uint(p + 24) > height) bad();
                frames++;
            }
            p += n + 12;
        }
        return dimensions(width, height, Math.max(frames, declared));
    }
    if (type === 'image/gif' && (tag(0, 'GIF87a') || tag(0, 'GIF89a'))) {
        const width = word(6, true), height = word(8, true);
        const palette = (flag: number) => flag & 128 ? 6 << (flag & 7) : 0;
        let p = 13 + palette(u8(10)), frames = 0;
        while (p < bytes.length) {
            const block = u8(p++);
            if (block === 0x3b) break;
            if (block === 0x21) p++;
            else if (block === 0x2c) {
                if (word(p, true) + word(p+4, true) > width || word(p+2, true) + word(p+6, true) > height) bad();
                p += 10 + palette(u8(p+8));
                dimensions(width, height, ++frames);
            } else bad();
            while (u8(p)) p += u8(p) + 1;
            p++;
        }
        return dimensions(width, height, frames);
    }
    if (type === 'image/webp' && tag(0, 'RIFF') && tag(8, 'WEBP') && uint(4, true) === bytes.length - 8) {
        const extent = (i: number) => 1 + word(i, true) + 65536 * u8(i+2);
        if (tag(12, 'VP8X')) {
            if (uint(16, true) !== 10) bad();
            const width = extent(24), height = extent(27);
            let frames = 0;
            for (let p = 30; p < bytes.length;) {
                const n = uint(p+4, true);
                requireBytes(p, n + 8);
                if (tag(p, 'ANMF')) {
                    if (n < 16 || (extent(p+8)-1)*2 + extent(p+14) > width ||
                        (extent(p+11)-1)*2 + extent(p+17) > height) bad();
                    frames++;
                }
                p += 8 + n + (n & 1);
            }
            return dimensions(width, height, frames || 1);
        }
        if (tag(12, 'VP8L') && u8(20) === 47) {
            const bits = uint(21, true);
            return dimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
        }
        if (tag(12, 'VP8 ') && tag(23, '\x9d\x01\x2a')) return dimensions(word(26, true) & 0x3fff, word(28, true) & 0x3fff);
    }
    return bad();
}
