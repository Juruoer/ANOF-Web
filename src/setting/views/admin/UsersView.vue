<script setup lang="ts">
import DataTable from '../../../components/DataTable.vue';
import {computed} from 'vue';
import {BatchSkip, runBatch} from '../../../api/batch.ts';
import {notify} from '../../../components/notifications.ts';
import type {AdminPageContext} from '../../page.ts';
import {cursorPagination, dateText, type TableOptions} from '../../../components/table.ts';
import type {User} from '../../../auth/protocol.ts';

const {context} = defineProps<{ context: AdminPageContext }>();
const {s, confirm, isAlive, openQuota} = context;

function enabled(user: User) {
    const target = !user.enabled;
    confirm(`${target ? '启用' : '禁用'}用户：${user.login}`, target ? '重新启用不会恢复旧会话。' : '禁用将使现有会话失效，不删除文件或返还配额。', `确认${target ? '启用' : '禁用'}用户`, () => s.value.run(async () => {
        const before = await s.value.api.user(user.id);
        if (before.user.role === 'administrator')
            throw Error('无法禁用管理员。');
        if (before.user.enabled !== user.enabled)
            throw Error(`${user.login}：账户状态已改变，请核对列表。`);
        await s.value.api.setEnabled(before, target);
    }, target ? '用户已启用；旧会话不会恢复。' : '用户已禁用，现有会话已失效。'));
}

const users = computed<TableOptions<User>>(() => ({
    label: '用户管理',
    pagination: cursorPagination(s.value),
    rows: s.value.users,
    sort: s.value.sort,
    onSort: sort => {
        void s.value.setSort(sort);
    },
    columns: [{key: 'login', label: '登录名', sortable: true, value: u => u.login}, {
        key: 'display_name',
        label: '显示名称',
        sortable: true,
        value: u => u.display_name
    }, {
        key: 'role',
        label: '角色',
        sortable: true,
        value: u => u.role === 'administrator' ? '管理员' : '成员'
    }, {key: 'status', label: '状态', sortable: true, value: u => u.enabled ? '已启用' : '已禁用'}, {
        key: 'created_at',
        label: '注册时间',
        sortable: true,
        value: u => dateText(u.created_at)
    }, {key: 'updated_at', label: '更新时间', value: u => dateText(u.updated_at)}],
    actions: u => [{
        label: '私有空间配额', run: () => {
            void openQuota(u);
        }
    }, {
        label: '公共贡献配额', run: () => {
            void openQuota(u, true);
        }
    }, {
        label: u.enabled ? '禁用用户' : '启用用户',
        run: () => enabled(u),
        disabled: u.role === 'administrator',
        reason: '无法禁用管理员。'
    }],
    bulk: [{
        label: '禁用所选用户',
        run: items => confirm('禁用所选用户', `依次处理 ${items.length} 个账户；管理员不可禁用，各项独立生效。`, '确认禁用用户', async () => {
            let results: {
                name: string;
                message: string;
            }[] = [];
            await s.value.run(async () => {
                results = await runBatch(items, u => u.login, async (u) => {
                    if (u.role === 'administrator')
                        throw new BatchSkip('跳过：无法禁用管理员。');
                    const before = await s.value.api.user(u.id);
                    if (!before.user.enabled)
                        throw new BatchSkip('跳过：用户已禁用。');
                    return s.value.api.setEnabled(before, false);
                }, isAlive);
            }, '批量处理结束。');
            if (isAlive())
                notify(results.map(r => `${r.name}：${r.message}`).join('\n'));
        })
    }]
}));
</script>

<template>
  <DataTable :options="users"/>
</template>
