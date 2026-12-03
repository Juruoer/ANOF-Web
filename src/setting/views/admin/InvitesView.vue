<script setup lang="ts">
import DataTable from '../../../components/DataTable.vue';
import {computed, onBeforeUnmount, ref, watch} from 'vue';
import type {AdminPageContext} from '../../page.ts';
import {cursorPagination, dateText, type TableOptions} from '../../../components/table.ts';
import {inviteStatus, type Invite} from '../../protocol.ts';
import {ElButton, ElInput} from 'element-plus';

import Dialog from '../../../components/Dialog.vue';
import {notify} from '../../../components/notifications.ts';
import {describeFailure} from '../../../api/errors.ts';
import {inputInteger} from '../../protocol.ts';

const {context} = defineProps<{ context: AdminPageContext }>();
const {s, confirm} = context;
const inviting = ref(false), count = ref('1'), seconds = ref('604800'), secret = ref('');
watch(() => s.value.secretId, id => { if (!id) secret.value = ''; }, {flush: 'sync'});

function clearSecret() {
    secret.value = '';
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

const copying = ref(false);
async function copySecret() {
    if (!secret.value || copying.value) return;
    const id = s.value.secretId;
    copying.value = true;
    try {
        await navigator.clipboard.writeText(secret.value);
        if (s.value.secretId !== id) return;
        clearSecret();
        notify('邀请码已复制。', 'success');
    } catch {
        if (s.value.secretId === id) notify('无法访问剪贴板，请选中邀请码后手动复制。', 'warning');
    } finally {
        copying.value = false;
    }
}

async function createInvite() {
    try {
        const max = inputInteger(count.value, 10000), expiry = inputInteger(seconds.value, 2592000);
        inviting.value = false;
        await s.value.createInvite(max, expiry);
    } catch (error) {
        notify(describeFailure(error), 'error');
    }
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
    actions: i => i.revoked_at ? [] : [{
        label: '撤销邀请',
        run: () => confirm(`撤销邀请 ${i.id}`, '撤销后不能再用于注册。', '确认撤销邀请', () => s.value.run(() => s.value.api.revoke(i.id), '邀请撤销已确认。'))
    }],
    bulk: [{
        label: '撤销所选邀请',
        run: items => confirm('批量撤销邀请', '各项独立执行，已经撤销的条目跳过。', '确认撤销邀请', () => s.value.revokeSelected(items))
    }]
}));
</script>

<template>
  <template v-if="!s.loading && !s.writing">
    <ElButton v-if="s.hasSecret && !secret" @click="secret=s.takeSecret()">显示一次性邀请码</ElButton>
    <template v-if="!s.error">
      <ElButton @click="inviting=true">创建邀请</ElButton>
      <DataTable :options="invites"/>
    </template>
  </template>
  <Dialog v-if="secret" :model-value="true" title="一次性邀请码" @close="clearSecret" @confirm="copySecret">
    <div>一次性邀请码：<input class="invite-code" aria-label="一次性邀请码" :value="secret" :size="secret.length + 1"
                          readonly autocomplete="off" :spellcheck="false"/></div>
    <template #footer>
      <ElButton type="primary" :disabled="copying" @click="copySecret">复制并关闭</ElButton>
    </template>
  </Dialog>
  <Dialog v-model="inviting" title="创建邀请" @confirm="createInvite">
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
