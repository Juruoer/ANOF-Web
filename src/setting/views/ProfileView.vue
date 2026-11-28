<script setup lang="ts">
import {watch} from 'vue';
import AccountField from '../../components/account/AccountField.vue';
import AccountForm from '../../components/account/AccountForm.vue';
import type {IdentityStore} from '../../auth/store.ts';
import {useAccountForm} from '../../auth/useAccountForm.ts';
import {requirements} from '../../auth/validation.ts';
import {validateDisplayName} from '../../auth/protocol.ts';

const {store} = defineProps<{ store: IdentityStore }>();
const {values, state, busy, submit} = useAccountForm(store, {display_name: store.state.user?.display_name ?? ''}, []);
watch(() => state.value.user?.display_name, (name, previous) => {
    if (name !== undefined && values.display_name === previous) values.display_name = name;
});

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
        await store.updateName(data.display_name);
        if (store.state.verification === 'verified' && store.state.user) values.display_name = store.state.user.display_name;
    });
}
</script>

<template>
  <AccountForm submit-label="保存显示名称" :busy="busy || state.busy || state.verification !== 'verified'" @submit="save">
    <template #description>
      <dl v-if="state.user" class="account-facts">
        <dt>登录名</dt>
        <dd>{{ state.user.login }}</dd>
        <dt>显示名称</dt>
        <dd>{{ state.user.display_name }}</dd>
        <dt>角色</dt>
        <dd>{{ state.user.role === 'administrator' ? '管理员' : '成员' }}</dd>
      </dl>
    </template>
    <AccountField v-model="values.display_name" label="新的显示名称" name="display_name"
                  :hint="requirements.display_name" :limit="128"/>
  </AccountForm>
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
