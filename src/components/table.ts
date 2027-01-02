import type {Sort} from '../api/pagination.ts';

export interface RowAction {
    label: string;
    run: () => void;
    disabled?: boolean;
    reason?: string
}

export interface Column<T> {
    key: string;
    label: string;
    value: (row: T) => string;
    sortable?: boolean;
    width?: number
}

export interface TablePagination {
    pageSize?: number;
    hasPrevious: boolean;
    hasNext: boolean;

    previousPage(): void;

    nextPage(): void;
}

export function cursorPagination(store: {
    previous: readonly unknown[];
    next: string | null;
    previousPage(): Promise<void>;
    nextPage(): Promise<void>;
}): TablePagination {
    return {
        hasPrevious: store.previous.length > 0,
        hasNext: store.next !== null,
        previousPage: () => {
            void store.previousPage();
        },
        nextPage: () => {
            void store.nextPage();
        },
    };
}

export interface TableOptions<T extends { id: string }> {
    label: string;
    emptyText?: string;
    rows: T[];
    columns: Column<T>[];
    sort?: Sort;
    onSort?: (sort: Sort) => void;
    pagination?: TablePagination;
    actions?: (row: T) => RowAction[];
    actionsWidth?: number;
    bulk?: { label: string; allowGuest?: boolean; run: (rows: T[]) => void }[];
}

export const dateText = (value: string | null | undefined) => value ? new Date(value).toLocaleString('zh-CN', {hour12: false}) : '—';
