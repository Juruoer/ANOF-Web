import {ApiError} from './errors.ts';
import type {Page} from './decode.ts';

export const DEFAULT_PAGE_SIZE = 100;

export function pageQuery(limit = DEFAULT_PAGE_SIZE, cursor?: string): string {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200 || (cursor !== undefined && (!/^(?=.{1,2048}$)[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(cursor)))) throw new ApiError('local');
    return `limit=${limit}${cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
}

// 仅保留最近五页；返回更早页面需显式重新读取，不自动遍历所有游标。
export class PageWindow<T> {
    #pages: Page<T>[] = [];
    get pages(): readonly Page<T>[] {
        return this.#pages;
    }

    clear(): void {
        this.#pages = [];
    }

    push(page: Page<T>): void {
        if (page.items.length > 200) throw new ApiError('protocol');
        this.#pages = [...this.#pages.slice(-4), page];
    }
}

export interface Sort {
    by: string;
    order: 'asc' | 'desc'
}

export const sortFields = {
    nodes: ['name', 'kind', 'size', 'created_at', 'updated_at'],
    trash: ['name', 'kind', 'size', 'deleted_at', 'expires_at'],
    users: ['login', 'display_name', 'role', 'status', 'created_at'],
    invites: ['status', 'used_count', 'max_uses', 'created_at', 'expires_at', 'revoked_at'],
    uploads: ['name', 'size', 'status', 'created_at', 'completed_at'],
} as const;

export function sortQuery(kind: keyof typeof sortFields, sort?: Sort): string {
    if (!sort) return '';
    if (!(sortFields[kind] as readonly string[]).includes(sort.by) || !['asc', 'desc'].includes(sort.order)) throw new ApiError('local');
    return `&sort_by=${sort.by}&sort_order=${sort.order}`;
}
