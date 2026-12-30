<script setup lang="ts">
import Placeholder from '../../../components/skeleton/Placeholder.vue';
import DataTable from '../../../components/DataTable.vue';
import {computed, onBeforeUnmount, ref, watch} from 'vue';
import type {AdminPageContext} from '../../page.ts';
import {cursorPagination, dateText, type TableOptions} from '../../../components/table.ts';
import {inputInteger, inviteStatus, type Invite} from '../../protocol.ts';
import {ElButton, ElInput} from 'element-plus';

import Dialog from '../../../components/Dialog.vue';
import {notify} from '../../../components/notifications.ts';
import {describeFailure} from '../../../api/errors.ts';

const {context} = defineProps<{ context: AdminPageContext }>();
const {s, confirm} = context;
const inviting = ref(false), count = ref('1'), seconds = ref('604800');
const secret = computed(() => s.value.secret);
const copying = ref(false);
watch(() => s.value.secretEpoch, () => { copying.value = false; }, {flush: 'sync'});

function clearSecret() {
    s.value.clearSecret();
}
function hidden() {
    if (document.visibilityState === 'hidden') clearSecret();
}
document.addEventListener('visibilitychange', hidden);
window.addEventListener('pagehide', clearSecret);
onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('pagehide', clearSecret);
    clearSecret();
});

async function copySecret() {
    if (!secret.value || copying.value) return;
    const epoch = s.value.secretEpoch;
    copying.value = true;
    try {
        await navigator.clipboard.writeText(secret.value);
        if (s.value.secretEpoch !== epoch) return;
        clearSecret();
        notify('邀请码已复制。', 'success');
    } catch {
        if (s.value.secretEpoch === epoch) notify('无法访问剪贴板，请选中邀请码后手动复制。', 'warning');
    } finally {
        if (s.value.secretEpoch === epoch) copying.value = false;
    }
}

async function createInvite() {
    try {
        const max = inputInteger(count.value, 10000), expiry = inputInteger(seconds.value, 2592000);
        await s.value.createInvite(max, expiry);
        inviting.value = false;
    } catch (error) {
        notify(describeFailure(error), 'error');
    }
}
const deletionWarning = '删除后邀请立即失效，所有管理员都无法再查看记录及邀请码。已注册账户不受影响。此操作无法撤销。';
function retryDeletes() {
    const ids = s.value.pendingDeletes;
    confirm('重试删除邀请记录', `再次删除以下结果未知的记录？${ids.join('、')}。${deletionWarning}`, '确认删除',
        () => s.value.retryDeletes(ids));
}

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
    actions: i => [{
        label: '查看邀请码',
        disabled: s.value.revealing,
        run: () => void s.value.revealInvite(i.id)
    }, ...(inviteStatus(i, s.value.asOf) === '有效' ? [{
        label: '撤销邀请',
        run: () => confirm(`撤销邀请 ${i.id}`, '撤销后不能再用于注册。', '确认撤销邀请', () => s.value.run(() => s.value.api.revoke(i.id), '邀请撤销已确认。'))
    }] : []), {
        label: '删除记录',
        run: () => confirm('删除邀请记录', `是否删除邀请 ${i.id}？${deletionWarning}`, '确认删除', () => s.value.deleteInvite(i.id))
    }],
    bulk: [{
        label: '撤销所选',
        run: items => confirm('批量撤销邀请', '仅撤销仍有效的邀请，撤销后不能再用于注册。', '确认撤销邀请', () => s.value.revokeSelected(items))
    }, {
        label: '删除所选',
        run: items => confirm('批量删除邀请记录', `已选择 ${items.length} 项。${deletionWarning}`, '确认删除', () => s.value.deleteSelected(items))
    }]
}));
</script>

<template>
  <div :inert="s.loading || s.writing">
    <ElButton v-if="s.pendingDeletes.length" @click="retryDeletes">重试删除结果未知的记录（{{ s.pendingDeletes.length }}）</ElButton>
    <template v-if="!s.error">
      <ElButton @click="clearSecret(); inviting=true">创建邀请</ElButton>
      <DataTable :options="invites" :loading="s.loading && !s.refreshing" :refreshing="s.refreshing || s.writing"/>
    </template>
  </div>
  <Dialog v-if="(secret || s.revealing) && !inviting" :reading="!secret" :key="s.secretEpoch" :model-value="true" title="邀请码" @close="clearSecret" @confirm="copySecret">
    <Placeholder v-if="!secret" :lines="2"/>
    <div v-else>邀请码：<input class="invite-code" aria-label="邀请码" :value="secret" :size="secret.length + 1"
                          readonly autocomplete="off" :spellcheck="false"/></div>
    <template #footer>
      <ElButton type="primary" :loading="copying" :disabled="copying || !secret" @click="copySecret">复制并关闭</ElButton>
    </template>
  </Dialog>
  <Dialog v-if="inviting" v-model="inviting" title="创建邀请" :busy="s.writing" @confirm="createInvite">
    <label>最多使用次数（1–10000）
      <ElInput v-model="count" aria-label="最多使用次数（1–10000）" inputmode="numeric" :maxlength="5"/>
    </label>
    <label>有效期秒数（1–2592000）
      <ElInput v-model="seconds" aria-label="有效期秒数（1–2592000）" inputmode="numeric" :maxlength="7"/>
    </label>
  </Dialog>
</template>

<style scoped>
.invite-code {
  max-width: 100%;
  font-family: monospace;
}
</style>
