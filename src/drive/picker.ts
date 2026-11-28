import {onScopeDispose, shallowRef} from 'vue';
import {notify} from '../components/notifications.ts';
import {describeFailure} from '../api/errors.ts';
import type {DriveApi} from './api.ts';
import type {Node, Space} from './protocol.ts';

export type PickerState = { kind: 'spaces' } | { kind: 'loading' } | { kind: 'error' } |
    {
        kind: 'directory';
        parent: Node;
        ancestors: Node[];
        children: Node[];
        cursor: string | undefined;
        next: string | null
    };

export function useDestinationPicker(api: DriveApi, spaces: () => Space[], select: (node: Node | null) => void) {
    let epoch = 0;
    let controller = new AbortController();
    const state = shallowRef<PickerState>({kind: 'spaces'});
    onScopeDispose(() => {
        epoch++;
        controller.abort();
        select(null);
    });

    function showSpaces() {
        epoch++;
        controller.abort();
        select(null);
        state.value = {kind: 'spaces'};
    }

    async function refresh(updated: Space[]) {
        const current = state.value;
        if (current.kind === 'directory' && updated.some(space => space.id === current.parent.space_id))
            await open(current.parent.id);
        else showSpaces();
    }

    async function open(id: string, cursor?: string): Promise<void> {
        const request = ++epoch;
        controller.abort();
        controller = new AbortController();
        const {signal} = controller;
        select(null);
        state.value = {kind: 'loading'};
        try {
            const parent = await api.node(id, signal);
            if (parent.kind !== 'directory' || !spaces().some(s => s.id === parent.space_id)) throw Error('目标目录无效。');
            const page = await api.children(parent, cursor, signal);
            const ancestors: Node[] = [parent], seen = new Set([parent.id]);
            while (ancestors[0]!.parent_id) {
                const id = ancestors[0]!.parent_id!;
                if (seen.has(id) || ancestors.length >= 128) throw Error('目标目录路径无效。');
                seen.add(id);
                const ancestor = await api.node(id, signal);
                if (ancestor.space_id !== parent.space_id || ancestor.kind !== 'directory') throw Error('目标目录路径无效。');
                ancestors.unshift(ancestor);
            }
            if (!spaces().some(space => space.id === parent.space_id && space.root_node_id === ancestors[0]!.id)) throw Error('目标目录路径无效。');
            if (request !== epoch) return;
            state.value = {
                kind: 'directory',
                parent,
                ancestors,
                children: page.items.filter(item => item.kind === 'directory'),
                cursor,
                next: page.next_cursor
            };
            select(parent);
        } catch (error) {
            if (request !== epoch) return;
            state.value = {kind: 'error'};
            notify(describeFailure(error), 'error');
        }
    }

    return {state, open, showSpaces, refresh};
}
