import tags from 'jsmediatags/dist/jsmediatags.min.js';
import {checkImage} from './image.ts';

function fallback() {
    self.postMessage(null);
}

// Only a bounded local Blob reaches the parser. Never follow embedded URLs.
self.onmessage = ({data}: MessageEvent<Blob>) => {
    new tags.Reader(data).setTagsToRead(['picture']).read({
        onError: fallback,
        onSuccess(result) {
            const bytes = result.tags.picture?.data;
            if (!bytes?.length || bytes.length > 512 * 1024) return fallback();
            try {
                const image = new Uint8Array(bytes);
                const type = image[0] === 0xff ? 'image/jpeg' : 'image/png';
                checkImage(image, type, 4_000_000);
                self.postMessage(new Blob([image], {type}));
            } catch {
                fallback();
            }
        }
    });
};
