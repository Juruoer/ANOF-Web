<script setup lang="ts">
import AccountField from '../../components/account/AccountField.vue';
import AccountForm from '../../components/account/AccountForm.vue';
import type {IdentityStore} from '../../auth/store.ts';
import {useAccountForm} from '../../auth/useAccountForm.ts';
import {requirements} from '../../auth/validation.ts';
import {validatePassword} from '../../auth/protocol.ts';

const {store} = defineProps<{ store: IdentityStore }>();
const {values, state, busy, submit} = useAccountForm(store, {
    current_password: '',
    new_password: '',
    confirm_password: ''
}, ['current_password', 'new_password', 'confirm_password']);

function validate(): string[] {
    const errors: string[] = [];
    for (const [label, value] of [['当前密码', values.current_password], ['新密码', values.new_password]] as const) {
        try {
            validatePassword(value);
        } catch {
            errors.push(label + '：' + requirements.password);
        }
    }
    if (values.new_password !== values.confirm_password) errors.push('两次新密码不一致。');
    return errors;
}

function save() {
    return submit(validate, data => store.changePassword(data.current_password, data.new_password));
}
</script>

<template>
  <AccountForm submit-label="确认修改密码" :busy="busy || state.busy || state.verification !== 'verified'" @submit="save">
    <template #description>
      <p>修改密码后需要重新登录。</p>
    </template>
    <AccountField v-model="values.current_password" label="当前密码" name="current_password" secret
                  autocomplete="current-password"/>
    <AccountField v-model="values.new_password" label="新密码" name="new_password" secret
                  :hint="requirements.password"
                  autocomplete="new-password"/>
    <AccountField v-model="values.confirm_password" label="确认新密码" name="confirm_password" secret
                  autocomplete="new-password"/>
  </AccountForm>
</template>
