import type {Page} from '../api/decode.ts';
import {invalid} from '../api/decode.ts';

type Entry = {
    id: string;
    kind: 'file' | 'directory';
    name: string;
    size?: string | null;
    verify?: (signal: AbortSignal) => Promise<string | undefined>;
};
export type Cursor = string | undefined;
export type Listing<T> = Page<T> & {cursor: Cursor; previous: Cursor[]};
type Source<T> = {
    read: (cursor: Cursor, signal: AbortSignal) => Promise<Page<T>>;
    show: (page: Listing<T>) => void;
    download: (file: T) => void;
    action: (file: T) => {label: string; run: () => void} | undefined;
};

export interface PreviewItem {
    id: string;
    name: string;
    size: string;
    verify?: Entry['verify'];
    download: () => void;
    action: ReturnType<Source<Entry>['action']>;
    adjacent: (direction: -1 | 1, signal: AbortSignal) => Promise<PreviewItem | null>;
    show: () => void;
}

// Keep the table on the last file actually opened. A page containing only directories
// can be skipped without ever replacing the visible table or probing file bodies.
export function previewItem<T extends Entry>(source: Source<T>, page: Listing<T>, file: T): PreviewItem {
    // Keep only recent list metadata for back-and-forth navigation. Every file
    // still goes through its own HEAD and GET when the user opens it.
    const recent = new Map<Cursor, Page<T>>([[page.cursor, page]]);
    return point(source, page, file, recent);
}

function point<T extends Entry>(source: Source<T>, page: Listing<T>, file: T, recent: Map<Cursor, Page<T>>): PreviewItem {
    const index = page.items.findIndex(item => item.id === file.id);
    if (index < 0 || file.kind !== 'file' || file.size == null) return invalid();
    return {
        id: file.id, name: file.name, size: file.size, verify: file.verify,
        download: () => source.download(file), action: source.action(file),
        show: () => source.show(page),
        async adjacent(direction, signal) {
            let current = page;
            let i = index + direction;
            const seen = new Set<Cursor>([current.cursor]);
            while (true) {
                signal.throwIfAborted();
                for (; i >= 0 && i < current.items.length; i += direction) {
                    const node = current.items[i]!;
                    if (node.kind === 'file') {
                        if (node.id === file.id) return invalid();
                        return point(source, current, node, recent);
                    }
                }
                if (direction === 1 ? !current.next_cursor : !current.previous.length) return null;
                const cursor = direction === 1 ? current.next_cursor! : current.previous.at(-1);
                if (seen.has(cursor)) return invalid();
                seen.add(cursor);
                const previous = direction === 1 ? [...current.previous, current.cursor] : current.previous.slice(0, -1);
                const result = recent.get(cursor) ?? await source.read(cursor, signal);
                signal.throwIfAborted();
                recent.delete(cursor);
                recent.set(cursor, result);
                if (recent.size > 5) recent.delete(recent.keys().next().value);
                current = {...result, cursor, previous};
                i = direction === 1 ? 0 : current.items.length - 1;
            }
        }
    };
}
