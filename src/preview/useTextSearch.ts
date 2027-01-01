import {onScopeDispose, ref, watch, type Ref} from 'vue';

// Flatten text only for lookup. Native ranges leave the syntax spans and links intact.
export function useTextSearch(container: Ref<HTMLElement | undefined>, revision: () => unknown) {
    const query = ref(''), position = ref(0), total = ref(0);
    let locate: ((index: number) => Range) | undefined;

    function clear() {
        CSS.highlights?.delete('anof-result');
        CSS.highlights?.delete('anof-current');
        locate = undefined;
        position.value = total.value = 0;
    }

    function move(delta: number) {
        const view = container.value;
        if (!view || !locate || !total.value) return;
        const index = (position.value - 1 + delta + total.value) % total.value;
        position.value = index + 1;
        const range = locate(index);
        CSS.highlights.set('anof-current', new Highlight(range));
        const rect = range.getBoundingClientRect(), box = view.getBoundingClientRect();
        view.scrollBy(rect.left - box.left - box.width / 2, rect.top - box.top - box.height / 2);
    }

    function search() {
        const view = container.value, needle = query.value;
        if (!view || !needle || !CSS.highlights) return;
        const nodes: Text[] = [], offsets: number[] = [];
        const walker = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
        let length = 0;
        while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            if (!node.length) continue;
            nodes.push(node);
            offsets.push(length);
            length += node.length;
        }
        const text = nodes.map(node => node.data).join('');
        const matches = new Uint32Array(Math.floor(text.length / needle.length));
        let count = 0;
        for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) matches[count++] = i;
        function nodeAt(offset: number) {
            let lo = 0, hi = offsets.length;
            while (hi - lo > 1) {
                const mid = (hi + lo) >> 1;
                if (offsets[mid]! <= offset) lo = mid;
                else hi = mid;
            }
            return lo;
        }
        locate = index => {
            const start = matches[index]!, end = start + needle.length;
            const a = nodeAt(start), b = nodeAt(end - 1);
            const range = new Range();
            range.setStart(nodes[a]!, start - offsets[a]!);
            range.setEnd(nodes[b]!, end - offsets[b]!);
            return range;
        };
        total.value = count;
        // Bound native highlight objects even for millions of identical characters.
        const marks = new Highlight();
        for (let i = 0; i < Math.min(2000, count); i++) marks.add(locate(i));
        CSS.highlights.set('anof-result', marks);
        move(1);
    }

    watch([query, revision], (_, __, cleanup) => {
        clear();
        if (query.value) {
            const timer = setTimeout(search, 120);
            cleanup(() => clearTimeout(timer));
        }
    }, {flush: 'post'});
    onScopeDispose(clear);
    return {query, position, total, move};
}
