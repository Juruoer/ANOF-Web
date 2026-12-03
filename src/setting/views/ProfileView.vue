<script setup lang="ts">
import {ElButton} from 'element-plus';
import DeletionDialog from '../components/DeletionDialog.vue';
import {ref, watch} from 'vue';
import AccountField from '../../components/account/AccountField.vue';
import Dialog from '../../components/Dialog.vue';
import type {IdentityStore} from '../../auth/store.ts';
import {useAccountForm} from '../../auth/useAccountForm.ts';
import {requirements} from '../../auth/validation.ts';
import {validateDisplayName} from '../../auth/protocol.ts';

const {store} = defineProps<{ store: IdentityStore }>();
const {values, state, busy, submit} = useAccountForm(store, {display_name: store.state.user?.display_name ?? ''}, []);
watch(() => state.value.user?.display_name, (name, previous) => {
    if (name !== undefined && values.display_name === previous) values.display_name = name;
});

const editing = ref(false), deleting = ref(false);
function editName() {
    values.display_name = state.value.user?.display_name ?? '';
    editing.value = true;
}

function validate(): string[] {
    try {
        validateDisplayName(values.display_name);
        return [];
    } catch {
        return [requirements.display_name];
    }
}

function save() {
    return submit(validate, async data => {
        if (await store.updateName(data.display_name)) editing.value = false;
        if (store.state.verification === 'verified' && store.state.user) values.display_name = store.state.user.display_name;
    });
}
</script>

<template>
  <dl v-if="state.user" class="account-facts">
    <dt>登录名</dt>
    <dd>{{ state.user.login }}</dd>
    <dt>显示名称</dt>
    <dd>{{ state.user.display_name }}</dd>
    <dt>角色</dt>
    <dd>{{ state.user.role === 'administrator' ? '管理员' : '成员' }}</dd>
  </dl>
  <ElButton :disabled="busy || state.busy || state.verification !== 'verified'" @click="editName">修改显示名称</ElButton>
  <ElButton v-if="state.user?.role === 'member'" type="danger" plain
            :disabled="busy || state.busy || state.verification !== 'verified'" @click="deleting=true">永久注销账户</ElButton>
  <Dialog v-if="editing" v-model="editing" append-to-body title="修改显示名称" cancel-label="取消修改" confirm-label="确认修改"
          :busy="busy" :confirm-disabled="state.busy || state.verification !== 'verified'" @confirm="save">
    <AccountField v-model="values.display_name" label="新的显示名称" name="display_name"
                  :hint="requirements.display_name" :limit="128"/>
    <ElButton v-if="state.verification==='failed'" :disabled="state.busy" @click="store.refresh()">重新核对身份</ElButton>
  </Dialog>
  <DeletionDialog v-if="deleting" title="永久注销账户" password-label="当前密码"
                  @close="deleting=false" @submit="password => store.deleteAccount(password)"/>
</template>

<style scoped>
.account-facts {
  display: grid;
  grid-template-columns: 90px minmax(0, 1fr);
  gap: 12px;
  font-size: 14px;
}

.account-facts dt {
  color: var(--anof-light-palette-24-color);
}

.account-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
