<script setup lang="ts">
import DataTable from '../../../components/DataTable.vue';
import {computed} from 'vue';
import {BatchSkip, runBatch} from '../../../api/batch.ts';
import {notify} from '../../../components/notifications.ts';
import type {AdminPageContext} from '../../page.ts';
import {cursorPagination, dateText, type TableOptions} from '../../../components/table.ts';
import {inviteStatus, type Invite} from '../../protocol.ts';
import {ElButton} from 'element-plus';

const {context} = defineProps<{ context: AdminPageContext }>();
const {s, confirm, isAlive} = context;
const emit = defineEmits<{ invite: [] }>();
const invites = computed<TableOptions<Invite>>(() => ({
    label: '邀请列表',
    pagination: cursorPagination(s.value),
    rows: s.value.invites,
    sort: s.value.sort,
    onSort: sort => {
        void s.value.setSort(sort);
    },
    columns: [{key: 'id', label: '邀请', value: i => i.id}, {
        key: 'status',
        label: '状态',
        sortable: true,
        value: i => inviteStatus(i, s.value.asOf)
    }, {key: 'used_count', label: '已用次数', sortable: true, value: i => String(i.used_count)}, {
        key: 'max_uses',
        label: '最多次数',
        sortable: true,
        value: i => String(i.max_uses)
    }, {key: 'created_at', label: '创建时间', sortable: true, value: i => dateText(i.created_at)}, {
        key: 'expires_at',
        label: '到期时间',
        sortable: true,
        value: i => dateText(i.expires_at)
    }, {key: 'revoked_at', label: '撤销时间', sortable: true, value: i => dateText(i.revoked_at)}],
    actions: i => i.revoked_at ? [] : [{
        label: '撤销邀请',
        run: () => confirm(`撤销邀请 ${i.id}`, '撤销后不能再用于注册。', '确认撤销邀请', () => s.value.run(() => s.value.api.revoke(i.id), '邀请撤销已确认。'))
    }],
    bulk: [{
        label: '撤销所选邀请',
        run: items => confirm('批量撤销邀请', '各项独立执行，已经撤销的条目跳过。', '确认撤销邀请', async () => {
            let results: {
                name: string;
                message: string;
            }[] = [];
            await s.value.run(async () => {
                results = await runBatch(items, i => i.id, i => {
                    if (i.revoked_at)
                        throw new BatchSkip('跳过：已撤销。');
                    return s.value.api.revoke(i.id);
                }, isAlive);
            }, '批量处理结束。');
            if (isAlive())
                notify(results.map(r => `${r.name}：${r.message}`).join('\n'));
        })
    }]
}));
</script>

<template>
  <ElButton @click="emit('invite')">创建邀请</ElButton>
  <DataTable :options="invites"/>
</template>
