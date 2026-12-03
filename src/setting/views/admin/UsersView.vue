<script setup lang="ts">
import DataTable from '../../../components/DataTable.vue';
import {ElButton} from 'element-plus';
import DeletionTasksDialog from '../../components/DeletionTasksDialog.vue';
import {computed, onBeforeUnmount, ref, shallowRef} from 'vue';
import DeletionDialog from '../../components/DeletionDialog.vue';
import {describeFailure} from '../../../api/errors.ts';
import {submitUserDeletions} from '../../deleteUsers.ts';
import type {AdminUser} from '../../protocol.ts';
import {notify} from '../../../components/notifications.ts';
import type {AdminPageContext} from '../../page.ts';
import {cursorPagination, dateText, type TableOptions} from '../../../components/table.ts';
import type {User} from '../../../auth/protocol.ts';

const {context} = defineProps<{ context: AdminPageContext }>();
const {s, confirm, isAlive, editQuota} = context;

let readEpoch = 0;
async function openQuota(user: User, contribution = false) {
    const epoch = ++readEpoch;
    try {
        const detail = await s.value.api.user(user.id, context.signal);
        const space = contribution ? await s.value.api.publicSpace(context.signal) : detail.private_space_id;
        const value = await s.value.api.quota({space, user: contribution ? user.id : null}, context.signal);
        if (isAlive() && epoch === readEpoch)
            editQuota(`${user.login} · ${contribution ? '公共贡献配额' : '私有空间配额'}`, value);
    } catch (e) {
        if (isAlive() && epoch === readEpoch)
            notify(describeFailure(e), 'error');
    }
}

const deletion = shallowRef<{profiles: AdminUser[]; skipped: string[]; bulk: boolean} | null>(null);
const viewingTasks = ref(false);
let preparing: AbortController | null = null;
onBeforeUnmount(() => {
    readEpoch++;
    preparing?.abort();
});

async function openDeletion(users: User[], bulk: boolean) {
    preparing?.abort();
    const read = new AbortController();
    preparing = read;
    const profiles: AdminUser[] = [], skipped: string[] = [];
    try {
        for (const user of users) {
            if (user.role === 'administrator') {
                skipped.push(user.login);
                continue;
            }
            const detail = await s.value.api.user(user.id, read.signal);
            read.signal.throwIfAborted();
            if (detail.user.role === 'member') profiles.push(detail);
            else skipped.push(detail.user.login);
        }
        if (!profiles.length) notify('管理员账户不能注销。', 'warning');
        else deletion.value = {profiles, skipped, bulk};
    } catch (error) {
        if (!read.signal.aborted) notify(describeFailure(error), 'error');
    } finally {
        if (preparing === read) preparing = null;
    }
}

async function submitDeletion(password: string) {
    const selection = deletion.value;
    if (!selection || !isAlive()) return;
    let report = '';
    try {
        await s.value.run(async () => {
            report = await submitUserDeletions(s.value.api, selection.profiles, selection.bulk, password, context.signal);
        }, () => report);
    } catch (error) {
        if (isAlive()) notify(describeFailure(error), 'error');
    }
}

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
    }, {
        label: '注销用户', run: () => void openDeletion([u], false),
        disabled: u.role === 'administrator', reason: '管理员账户不能注销。'
    }],
    bulk: [{label: '注销用户', run: items => void openDeletion(items, true)}, {
        label: '禁用所选用户',
        run: items => confirm('禁用所选用户', `依次处理 ${items.length} 个账户；管理员不可禁用，各项独立生效。`, '确认禁用用户', () => s.value.disableSelected(items))
    }]
}));
</script>

<template>
  <ElButton link type="primary" @click="viewingTasks=true">查看正在注销的用户</ElButton>
  <DataTable :options="users"/>
  <DeletionTasksDialog v-if="viewingTasks" :api="s.api" @close="viewingTasks=false"/>
  <DeletionDialog v-if="deletion" title="注销用户" password-label="管理员当前密码"
                  @close="deletion=null" @submit="submitDeletion">
    <p>注销目标（{{ deletion.profiles.length }} 人）：{{ deletion.profiles.map(p => p.user.login).join('、') }}</p>
    <p v-if="deletion.skipped.length">跳过管理员：{{ deletion.skipped.join('、') }}</p>
  </DeletionDialog>
</template>
