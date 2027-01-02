<script setup lang="ts" generic="T extends {id:string}">
import {computed, shallowRef, watch} from 'vue';
import Placeholder from './skeleton/Placeholder.vue';
import {ElTable, ElTableColumn, ElButton, ElSkeletonItem, type TableInstance} from 'element-plus';
import {protectedAction} from '../auth/protected.ts';
import RowActions from './RowActions.vue';
import {DEFAULT_PAGE_SIZE} from '../api/pagination.ts';
import type {TableOptions} from './table.ts';
import 'element-plus/es/components/table/style/css';
import 'element-plus/es/components/table-column/style/css';

const {options, loading, refreshing, skeletonRows = 5} = defineProps<{
    options: TableOptions<T>;
    loading?: boolean;
    refreshing?: boolean;
    skeletonRows?: number;
}>();
const slots = defineSlots<{name?: (props: {row: T}) => unknown; actions?: (props: {row: T}) => unknown}>();
const table = shallowRef<TableInstance>();
const locked = computed(() => !!(loading || refreshing));
const widths = computed(() => [
    ...(options.bulk?.length ? ['48px'] : []),
    ...options.columns.map(column => column.width ? column.width + 'px' : 'minmax(80px, 1fr)'),
    ...(options.actions || slots.actions ? [(options.actionsWidth ?? 180) + 'px'] : [])
]);
const selected = shallowRef<T[]>([]);
watch(locked, busy => {
    if (busy && selected.value.length) table.value?.clearSelection();
});
// Resolve selected IDs against the latest page after a background update.
watch(() => options.rows, rows => {
    for (const old of selected.value) {
        if (!rows.some(row => row.id === old.id)) table.value?.toggleRowSelection(old, false);
    }
    select(selected.value);
});

function deselect(ids: ReadonlySet<string>) {
    for (const row of selected.value) {
        if (ids.has(row.id)) table.value?.toggleRowSelection(row, false);
    }
}
defineExpose({deselect});

function bulk(action: {
    allowGuest?: boolean;
    run: (rows: T[]) => void;
}) {
    if (locked.value || !selected.value.length) return;
    const run = () => action.run([...selected.value]);
    if (action.allowGuest) run();
    else protectedAction(run);
}

const defaultSort = computed(() => options.sort ? {
    prop: options.sort.by,
    order: options.sort.order === 'asc' ? 'ascending' as const : 'descending' as const
} : {prop: '', order: 'ascending' as const});

// Navigation may reset the server sort without remounting the header.
watch(() => [defaultSort.value.prop, defaultSort.value.order] as const, ([prop, order], [oldProp, oldOrder]) => {
    if (prop && (prop !== oldProp || order !== oldOrder)) table.value?.sort(prop, order);
});

function select(rows: T[]) {
    const ids = new Set(rows.map(row => row.id));
    selected.value = options.rows.filter(row => ids.has(row.id));
}

function sort({prop, order}: {
    prop: string | null;
    order: string | null;
}) {
    if (!locked.value && order && prop && (prop !== defaultSort.value.prop || order !== defaultSort.value.order))
        options.onSort?.({by: prop, order: order === 'ascending' ? 'asc' : 'desc'});
}
</script>
<template>
  <div class="data-table" :aria-busy="locked" :inert="locked">
    <div v-if="options.bulk?.length" class="selection-toolbar">
      <span>已选 {{ selected.length }} 项（仅当前页）</span>
      <ElButton v-for="action in options.bulk" :key="action.label" :disabled="!selected.length"
                @click="bulk(action)">
        {{ action.label }}
      </ElButton>
    </div>
    <ElTable ref="table" :data="loading ? [] : options.rows" row-key="id" :aria-label="options.label"
             :empty-text="options.emptyText ?? '暂无内容'"
             :default-sort="defaultSort" @selection-change="select" @sort-change="sort">
      <template v-if="loading" #empty>
        <Placeholder>
          <div v-for="n in skeletonRows" :key="n" class="placeholder-row" :style="{gridTemplateColumns: widths.join(' ')}">
            <span v-for="(_,i) in widths" :key="i"><ElSkeletonItem variant="text"/></span>
          </div>
        </Placeholder>
      </template>
      <ElTableColumn v-if="options.bulk?.length" type="selection" reserve-selection :width="48"/>
      <ElTableColumn v-for="column in options.columns" :key="column.key" :prop="column.key" :label="column.label"
                     :sortable="column.sortable?'custom':false" :sort-orders="['ascending','descending']"
                     v-bind="column.width?{width:column.width}:{}" show-overflow-tooltip>
        <template #default="{row}">
          <slot v-if="column.key==='name' && slots.name" name="name" :row="row"/>
          <template v-else>{{ column.value(row) }}</template>
        </template>
      </ElTableColumn>
      <ElTableColumn v-if="options.actions || slots.actions" label="操作" :width="options.actionsWidth ?? 180">
        <template #default="{row}">
          <slot name="actions" :row="row">
            <RowActions v-if="options.actions" :locked="locked" :actions="options.actions(row)"/>
          </slot>
        </template>
      </ElTableColumn>
    </ElTable>
    <nav v-if="options.pagination" class="table-pagination" aria-label="列表分页">
      <ElButton :disabled="!options.pagination.hasPrevious" @click="options.pagination.previousPage()">上一页
      </ElButton>
      <ElButton :disabled="!options.pagination.hasNext" @click="options.pagination.nextPage()">下一页</ElButton>
      <span>每页最多 {{ options.pagination.pageSize ?? DEFAULT_PAGE_SIZE }} 项</span>
    </nav>
  </div>
</template>

<style scoped>
.data-table {
  margin: 16px 0;
  min-width: 0;
}

.data-table[aria-busy="true"] :deep(.el-table__empty-text) {
  width: 100%;
}

.placeholder-row {
  display: grid;
  align-items: center;
  height: 48px;
  line-height: normal;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.placeholder-row span {
  padding: 0 12px;
}

.data-table :deep(.el-checkbox__original) {
  z-index: 2;
  width: 100%;
  height: 100%;
  left: 0;
  top: 0;
  cursor: pointer;
}

.data-table :deep(.el-checkbox__inner) {
  pointer-events: none;
}

.table-pagination {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;
  border-top: 1px solid var(--anof-light-palette-14-color);
  padding-top: 16px;
  font-size: 12px;
  color: var(--anof-light-muted-color);
}
</style>
