<script setup lang="ts" generic="T extends {id:string}">
import {computed, shallowRef, watch} from 'vue';
import {ElTable, ElTableColumn, ElButton} from 'element-plus';
import {protectedAction} from '../auth/protected.ts';
import RowActions from './RowActions.vue';
import {DEFAULT_PAGE_SIZE} from '../api/pagination.ts';
import type {TableOptions} from './table.ts';
import 'element-plus/es/components/table/style/css';
import 'element-plus/es/components/table-column/style/css';

const {options} = defineProps<{
    options: TableOptions<T>;
}>();
const selected = shallowRef<T[]>([]);
watch(() => options.rows, () => {
    selected.value = [];
});

function bulk(action: {
    run: (rows: T[]) => void;
}) {
    protectedAction(() => action.run([...selected.value]));
}

const defaultSort = computed(() => options.sort ? {
    prop: options.sort.by,
    order: options.sort.order === 'asc' ? 'ascending' as const : 'descending' as const
} : {prop: '', order: 'ascending' as const});

function select(rows: T[]) {
    selected.value = rows.map(row => options.rows.find(item => item.id === row.id)!);
}

function sort({prop, order}: {
    prop: string | null;
    order: string | null;
}) {
    if (order && prop)
        options.onSort?.({by: prop, order: order === 'ascending' ? 'asc' : 'desc'});
}
</script>
<template>
  <div class="data-table">
    <div v-if="options.bulk?.length" class="selection-toolbar">
      <span>已选 {{ selected.length }} 项（仅当前页）</span>
      <ElButton v-for="action in options.bulk" :key="action.label" :disabled="!selected.length"
                @click="bulk(action)">
        {{ action.label }}
      </ElButton>
    </div>
    <ElTable :data="options.rows" row-key="id" :aria-label="options.label"
             :empty-text="options.emptyText ?? '暂无内容'"
             :default-sort="defaultSort" @selection-change="select" @sort-change="sort">
      <ElTableColumn v-if="options.bulk?.length" type="selection" :width="48"/>
      <ElTableColumn v-for="column in options.columns" :key="column.key" :prop="column.key" :label="column.label"
                     :sortable="column.sortable?'custom':false" :sort-orders="['ascending','descending']"
                     v-bind="column.width?{width:column.width}:{}" show-overflow-tooltip>
        <template #default="{row}">{{ column.value(row) }}</template>
      </ElTableColumn>
      <ElTableColumn v-if="options.actions" label="操作" :width="180">
        <template #default="{row}">
          <RowActions :actions="options.actions!(row)"/>
        </template>
      </ElTableColumn>
    </ElTable>
    <nav v-if="options.pagination" class="table-pagination" aria-label="列表分页">
      <ElButton :disabled="!options.pagination.hasPrevious" @click="options.pagination.previousPage()">上一页
      </ElButton>
      <ElButton :disabled="!options.pagination.hasNext" @click="options.pagination.nextPage()">下一页</ElButton>
      <span>每页最多 {{ DEFAULT_PAGE_SIZE }} 项</span>
    </nav>
  </div>
</template>

<style scoped>
.data-table {
  margin: 16px 0;
  min-width: 0;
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
