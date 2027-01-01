import type {Sort} from '../api/pagination.ts';
import {ApiError, CONFLICT, describeFailure, RECONCILE} from '../api/errors.ts';
import {invalid} from '../api/decode.ts';
import {selectionReport, validateSelection} from '../api/batch.ts';
import {canEdit} from './protocol.ts';
import {DriveApi} from './api.ts';
import type {Node, Space, Trash} from './protocol.ts';

export type DriveRoute = { kind: 'spaces' } | { kind: 'directory'; space: string; node: string } | {
    kind: 'search';
    space: string;
    query: string
} | { kind: 'trash'; space: string } | { kind: 'detail'; space: string; item: string };

export class DriveStore {
    readonly api: DriveApi;
    sort: Sort = {by: 'name', order: 'asc'};

    async setSort(sort: Sort): Promise<void> {
        this.sort = sort;
        await this.refresh(false);
    }

    route: DriveRoute = {kind: 'spaces'};
    spaces: Space[] = [];
    directory: Node | null = null;
    detail: Trash | null = null;
    nodes: Node[] = [];
    ancestors: Node[] = [];
    trash: Trash[] = [];
    next: string | null = null;
    cursor: string | undefined;
    previous: (string | undefined)[] = [];
    loading = false;
    refreshing = false;
    writing = false;
    notice = '';
    error = false;
    #epoch = 0;
    #alive = true;
    #controller = new AbortController();
    onChange: () => void = () => {
    };

    constructor(api: DriveApi) {
        this.api = api;
    }

    destroy(): void {
        this.#alive = false;
        this.#epoch++;
        this.#controller.abort();
        this.spaces = [];
        this.nodes = [];
        this.ancestors = [];
        this.trash = [];
        this.directory = null;
        this.detail = null;
        this.onChange = () => {
        };
    }

    async go(route: DriveRoute): Promise<void> {
        if (this.writing || !this.#alive) return;
        this.sort = route.kind === 'trash' ? {by: 'deleted_at', order: 'desc'} : {by: 'name', order: 'asc'};
        this.previous = [];
        this.notice = '';
        await this.#read(route);
    }

    async refresh(retain = true): Promise<void> {
        if (!this.writing) {
            this.previous = [];
            this.notice = '';
            await this.#read(this.route, undefined, retain);
        }
    }

    get viewVersion(): number {
        return this.#epoch;
    }

    // Background reads leave the visible table and the user's navigation intact.
    async refreshPublished(viewSignal: AbortSignal, reset: boolean): Promise<void> {
        const {route, directory, sort} = this;
        if (!this.#alive || this.loading || this.writing || this.error) return;
        const signal = AbortSignal.any([viewSignal, this.#controller.signal]);
        signal.throwIfAborted();
        const cursor = reset ? undefined : this.cursor;
        const result = route.kind === 'search'
            ? await this.api.search(route.space, route.query, cursor, signal, sort)
            : route.kind === 'directory' && directory
                ? await this.api.children(directory, cursor, signal, sort) : invalid();
        if (signal.aborted || this.writing) return;
        if (reset) {
            this.cursor = undefined;
            this.previous = [];
        }
        this.nodes = result.items;
        this.next = result.next_cursor;
        this.onChange();
    }

    async returnFromPreview(cursor: string | undefined, previous: (string | undefined)[]) {
        if (this.cursor === cursor || !this.#alive || this.loading || this.writing) return;
        this.previous = previous.slice(-4);
        await this.#read(this.route, cursor);
    }

    async nextPage(): Promise<void> {
        if (!this.next || this.loading || this.writing) return;
        this.previous = [...this.previous.slice(-3), this.cursor];
        await this.#read(this.route, this.next);
    }

    async previousPage(): Promise<void> {
        if (!this.previous.length || this.loading || this.writing) return;
        await this.#read(this.route, this.previous.pop());
    }

    async #read(route: DriveRoute, cursor?: string, retain = false): Promise<void> {
        if (!this.#alive) return;
        const epoch = ++this.#epoch;
        this.#controller.abort();
        this.#controller = new AbortController();
        const signal = this.#controller.signal;
        const sameRoute = this.route === route;
        this.route = route;
        this.cursor = cursor;
        this.refreshing = retain && !this.error && !this.loading;
        this.loading = true;
        this.error = false;
        if (!sameRoute) {
            this.directory = null;
            this.ancestors = [];
            this.detail = null;
        }
        if (!this.refreshing) {
            this.nodes = [];
            this.trash = [];
            this.next = null;
        }
        this.onChange();
        try {
            const spaces = await this.api.spaces(signal);
            let directory: Node | null = null, detail: Trash | null = null, nodes: Node[] = [], trash: Trash[] = [],
                next: string | null = null;
            const ancestors: Node[] = [];
            if (route.kind !== 'spaces') {
                const space = spaces.find(s => s.id === route.space);
                if (!space) invalid();
                if (route.kind === 'directory') {
                    directory = await this.api.node(route.node, signal);
                    if (directory.space_id !== route.space || directory.kind !== 'directory' || (directory.parent_id === null && directory.id !== space.root_node_id)) invalid();
                    let ancestor = directory;
                    const visited = new Set([ancestor.id]);
                    while (ancestor.parent_id) {
                        if (ancestors.length >= 128 || visited.has(ancestor.parent_id)) invalid();
                        ancestor = await this.api.node(ancestor.parent_id, signal);
                        if (ancestor.space_id !== space.id || ancestor.kind !== 'directory') invalid();
                        visited.add(ancestor.id);
                        ancestors.unshift(ancestor);
                    }
                    if (ancestor.id !== space.root_node_id) invalid();
                    const result = await this.api.children(directory, cursor, signal, this.sort);
                    nodes = result.items;
                    next = result.next_cursor;
                } else if (route.kind === 'search') {
                    const result = await this.api.search(route.space, route.query, cursor, signal, this.sort);
                    nodes = result.items;
                    next = result.next_cursor;
                } else if (route.kind === 'trash') {
                    const result = await this.api.trashList(route.space, cursor, signal, undefined, this.sort);
                    trash = result.items;
                    next = result.next_cursor;
                } else detail = await this.api.trash(route.item, route.space, signal);
            }
            if (epoch !== this.#epoch || !this.#alive) return;
            this.spaces = spaces;
            this.directory = directory;
            this.detail = detail;
            this.nodes = nodes;
            this.trash = trash;
            this.next = next;
            this.ancestors = ancestors;
        } catch (error) {
            if (epoch !== this.#epoch || !this.#alive) return;
            this.nodes = [];
            this.trash = [];
            this.directory = null;
            this.ancestors = [];
            this.next = null;
            this.error = true;
            this.notice = describeFailure(error);
        } finally {
            if (epoch === this.#epoch && this.#alive) {
                this.loading = false;
                this.refreshing = false;
                this.onChange();
            }
        }
    }

    copy(source: Node, target: Node, name: string) {
        // The destination read in mutate also reconciles an unknown POST outcome.
        return this.mutate(() => this.api.copy(source, target, name), [],
            source.kind === 'directory' ? '目录已复制。' : '文件已复制。',
            {kind: 'directory', space: target.space_id, node: target.id},
            '复制结果未知，请核对目标目录。同名条目不能证明复制成功，请勿重复提交。');
    }

    async mutate(action: () => Promise<unknown>, reconcile: (() => Promise<unknown>)[], success: string | (() => string), after: DriveRoute, unknownNotice?: string): Promise<void> {
        if (this.loading || this.writing || !this.#alive) throw new ApiError('busy');
        this.writing = true;
        this.notice = '';
        this.onChange();
        let notice = '';
        let destination = after;
        try {
            await action();
            notice = typeof success === 'string' ? success : success();
        } catch (error) {
            notice = describeFailure(error);
            if (!(error instanceof ApiError) || error.kind !== 'unknown') destination = this.route;
            if (error instanceof ApiError && (error.kind === 'unknown' || error.status === 412)) {
                notice = error.status === 412 ? CONFLICT : unknownNotice ?? RECONCILE;
                if (error.status === 412) destination = this.route;
                let failed = false;
                for (const query of reconcile.slice(0, 3)) {
                    if (!this.#alive) return;
                    try {
                        await query();
                    } catch {
                        failed = true;
                    }
                }
                if (failed) notice += ' 部分核对未得到可见结果；请检查当前列表或重新读取，不能据此判断写入未生效。';
            }
        } finally {
            if (this.#alive) {
                this.previous = [];
                await this.#read(destination);
                if (this.#alive) {
                    this.notice = notice + (this.error ? ' 当前视图也未能重新读取。' : '');
                    this.writing = false;
                    this.onChange();
                }
            }
        }
    }

    async batchNodes(nodes: Node[], parent?: Node) {
        validateSelection(nodes, this.nodes);
        const space = this.spaces.find(s => 'space' in this.route && s.id === this.route.space);
        if (!space || (parent && (parent.space_id !== space.id || parent.kind !== 'directory'))) throw new ApiError('local');
        const skipped = new Map<string, string>();
        for (const node of nodes) {
            if (!canEdit(node, space, this.api.user)) skipped.set(node.id, '跳过：没有操作权限。');
        }
        const signal = this.#controller.signal;
        let report = '';
        await this.mutate(async () => {
            report = await selectionReport(parent ? '移动到所选目录' : '移入回收站', nodes, n => n.name, skipped,
                eligible => parent ? this.api.moveNodes(eligible, parent.id) : this.api.trashNodes(eligible),
                async node => {
                    if (parent) {
                        const current = await this.api.node(node.id, signal);
                        return current.parent_id === parent.id ? '节点当前位于目标目录。' : '节点当前位于其他目录。';
                    }
                    const list = await this.api.trashList(node.space_id, undefined, signal, node.id);
                    return list.items.length ? '回收站当前可见此节点。' : '回收站当前未查到此节点。';
                }, signal);
        }, [], () => report, this.route);
    }

    async batchTrash(items: Trash[], purge: boolean) {
        validateSelection(items, this.trash);
        const signal = this.#controller.signal;
        let report = '';
        await this.mutate(async () => {
            report = await selectionReport(purge ? '永久删除' : '恢复到原位置', items, t => t.name, new Map(),
                eligible => purge ? this.api.purgeItems(eligible) : this.api.restoreItems(eligible),
                async item => {
                    const observations: string[] = [];
                    try {
                        await this.api.trash(item.id, item.space_id, signal);
                        observations.push('回收站条目仍可见');
                    } catch (error) {
                        if (!(error instanceof ApiError && error.status === 404)) throw error;
                        observations.push('回收站条目当前不可见');
                    }
                    try {
                        await this.api.node(item.root_node_id, signal);
                        observations.push('原根节点当前可见');
                    } catch (error) {
                        if (!(error instanceof ApiError && error.status === 404)) throw error;
                        observations.push('原根节点当前不可见');
                    }
                    return observations.join('，') + '。';
                }, signal);
        }, [], () => report, this.route);
    }
}
