<script setup lang="ts">
import DriveOperationDialog from '../../components/drive/DriveOperationDialog.vue';
import DataTable from '../../components/DataTable.vue';
import {computed} from 'vue';
import {formatBytes} from '../../components/quantity.ts';
import {ApiError} from '../../api/errors.ts';
import {runBatch} from '../../api/batch.ts';
import type {DrivePageContext} from '../page.ts';
import {cursorPagination, dateText, type TableOptions} from '../../components/table.ts';
import type {Trash} from '../protocol.ts';

const {context} = defineProps<{ context: DrivePageContext }>();
const {s, busy, operation, confirm, report} = context;

async function trashOperation(item: Trash, purge: boolean) {
    try {
        return await (purge ? s.value.api.purge(item) : s.value.api.restore(item));
    } catch (error) {
        if (error instanceof ApiError && error.kind === 'unknown') {
            for (const query of [() => s.value.api.trash(item.id, item.space_id), () => s.value.api.node(item.root_node_id)])
                try {
                    await query();
                } catch {
                }
        }
        throw error;
    }
}

function trashBatch(items: Trash[], purge: boolean) {
    confirm(purge ? '永久删除所选项' : '恢复所选项', `依次处理 ${items.length} 项，各项独立生效。`, purge ? '确认永久删除' : '确认恢复', async () => {
        let results: {
            name: string;
            message: string;
        }[] = [];
        await s.value.mutate(async () => {
            results = await runBatch(items, i => i.name, i => trashOperation(i, purge));
        }, [], '批量操作已结束。', s.value.route);
        report(results);
    });
}

const trashOptions = computed<TableOptions<Trash>>(() => ({
    label: '回收站',
    emptyText: '回收站为空。',
    pagination: cursorPagination(s.value),
    rows: s.value.trash,
    sort: s.value.sort,
    onSort: sort => {
        void s.value.setSort(sort);
    },
    columns: [
        {key: 'name', label: '名称', sortable: true, value: t => t.name}, {
            key: 'kind',
            label: '类型',
            sortable: true,
            value: t => t.kind === 'file' ? '文件' : '目录'
        }, {key: 'size', label: '大小', sortable: true, value: t => formatBytes(t.logical_bytes)},
        {key: 'path', label: '原位置', value: t => '/' + t.original_path_segments.join('/')}, {
            key: 'deleted_at',
            label: '删除时间',
            sortable: true,
            value: t => dateText(t.deleted_at)
        }, {key: 'expires_at', label: '到期时间', sortable: true, value: t => dateText(t.expires_at)},
    ],
    actions: item => [{
        label: '恢复到原位置',
        run: () => confirm(`恢复：${item.name}`, `恢复到 /${item.original_path_segments.join('/')}，缺失目录会占用节点额度。`, '确认恢复', () => s.value.mutate(() => s.value.api.restore(item), [() => s.value.api.trash(item.id, item.space_id), () => s.value.api.node(item.root_node_id)], '条目已恢复。', s.value.route))
    }, {
        label: '永久删除',
        run: () => confirm(`永久删除：${item.name}`, '此操作不可恢复。', '确认永久删除', () => s.value.mutate(() => s.value.api.purge(item), [() => s.value.api.trash(item.id, item.space_id)], '永久删除已确认。', s.value.route))
    }],
    bulk: [{label: '恢复所选项', run: items => trashBatch(items, false)}, {
        label: '永久删除所选项',
        run: items => trashBatch(items, true)
    }]
}));
</script>

<template>
  <div class="drive" :aria-busy="busy">
    <p v-if="busy">{{ s.writing ? '正在处理，请勿重复提交。' : '正在读取…' }}</p>
    <template v-else-if="!s.error && s.route.kind==='trash'">
      <DataTable :options="trashOptions"/>
    </template>
    <DriveOperationDialog v-if="operation" :operation="operation" :drive="s.api" @close="operation=null"/>
  </div>
</template>
