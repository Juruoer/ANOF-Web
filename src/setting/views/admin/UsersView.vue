<script setup lang="ts">
import Placeholder from '../../../components/skeleton/Placeholder.vue';
import ResourcesDialog from '../../components/ResourcesDialog.vue';
import DataTable from '../../../components/DataTable.vue';
import {ElButton} from 'element-plus';
import ActivityList from '../../components/ActivityList.vue';
import Dialog from '../../../components/Dialog.vue';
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

const {context, securityEnabled, blocked} = defineProps<{ context: AdminPageContext; securityEnabled: boolean; blocked: boolean }>();
const securityTarget = shallowRef<{user: string}>();
const {s, confirm, isAlive} = context;

const resourceUser = shallowRef<User>();
const deletion = shallowRef<{profiles: AdminUser[]; skipped: string[]; bulk: boolean} | null>(null);
const viewingTasks = ref(false);
const preparing = shallowRef<AbortController>();
function closeDeletion() {
    preparing.value?.abort();
    preparing.value = undefined;
    deletion.value = null;
}
onBeforeUnmount(closeDeletion);

async function openDeletion(users: User[], bulk: boolean) {
    closeDeletion();
    const read = new AbortController();
    preparing.value = read;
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
        if (preparing.value === read) preparing.value = undefined;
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
        label: '资源管理', run: () => { resourceUser.value = u; }
    }, {
        label: u.enabled ? '禁用用户' : '启用用户',
        run: () => enabled(u),
        disabled: u.role === 'administrator',
        reason: '无法禁用管理员。'
    }, {
        label: '注销用户', run: () => void openDeletion([u], false),
        disabled: u.role === 'administrator', reason: '管理员账户不能注销。'
    }, ...(securityEnabled ? [{
        label: '安全记录', run: () => { securityTarget.value = {user: u.id}; }
    }] : [])],
    bulk: [{label: '注销用户', run: items => void openDeletion(items, true)}, {
        label: '禁用所选用户',
        run: items => confirm('禁用所选用户', `依次处理 ${items.length} 个账户；管理员不可禁用，各项独立生效。`, '确认禁用用户', () => s.value.disableSelected(items))
    }]
}));
</script>

<template>
  <ElButton v-if="!s.error" link type="primary" @click="viewingTasks=true">查看正在注销的用户</ElButton>
  <DataTable v-if="!s.error" :options="users" :loading="s.loading && !s.refreshing" :refreshing="s.refreshing || s.writing"/>
  <Dialog v-if="securityTarget && securityEnabled" :model-value="true" title="安全记录" @update:model-value="securityTarget=undefined">
    <div class="security-events">
      <p>用户 ID：{{ securityTarget.user }}</p>
      <ActivityList :key="securityTarget.user" :scope="securityTarget" :client="s.api.client" :blocked="blocked"/>
    </div>
    <template #footer><ElButton @click="securityTarget=undefined">关闭</ElButton></template>
  </Dialog>
  <ResourcesDialog v-if="resourceUser" :api="s.api" :user="resourceUser" @close="resourceUser=undefined"/>
  <DeletionTasksDialog v-if="viewingTasks" :api="s.api" @close="viewingTasks=false"/>
  <DeletionDialog v-if="deletion || preparing" title="注销用户" password-label="管理员当前密码"
                  :reading="!!preparing" @close="closeDeletion" :submit="submitDeletion">
    <Placeholder v-if="preparing" :lines="2"/>
    <template v-else-if="deletion">
      <p>注销目标（{{ deletion.profiles.length }} 人）：{{ deletion.profiles.map(p => p.user.login).join('、') }}</p>
      <p v-if="deletion.skipped.length">跳过管理员：{{ deletion.skipped.join('、') }}</p>
    </template>
  </DeletionDialog>
</template>

<style scoped>
.security-events { width: min(68rem, calc(100vw - 5rem)); }
</style>
