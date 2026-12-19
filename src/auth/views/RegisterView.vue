<script setup lang="ts">
import AuthFooter from '../components/AuthFooter.vue';
import AccountField from '../../components/account/AccountField.vue';
import AccountForm from '../../components/account/AccountForm.vue';
import type {IdentityStore} from '../store.ts';
import {useAccountForm} from '../useAccountForm.ts';
import {navigate} from '../../router.ts';
import {requirements, registrationErrors} from '../validation.ts';

const {store} = defineProps<{ store: IdentityStore }>();
const {values, state, busy, submit} = useAccountForm(store, {
    login: '',
    display_name: '',
    invite_token: '',
    password: '',
    confirm_password: ''
}, ['invite_token', 'password', 'confirm_password']);

function validate(): string[] {
    const errors = registrationErrors(values);
    if (values.password !== values.confirm_password) errors.push('两次密码不一致。');
    return errors;
}

function save() {
    return submit(validate, async data => {
        const confirmed = await store.register(data.login, data.display_name, data.password, data.invite_token);
        if (confirmed && location.hash === '#/register') navigate('login');
    });
}
</script>

<template>
  <AccountForm submit-label="注册" :busy="busy || state.busy || state.verification !== 'verified'" @submit="save">
    <AccountField v-model="values.login" label="登录名" name="login" autocomplete="username"
                  :hint="requirements.login"
                  :limit="32"/>
    <AccountField v-model="values.display_name" label="显示名称" name="display_name" :limit="128"/>
    <AccountField v-model="values.invite_token" label="邀请码" name="invite_token" secret
                  :hint="requirements.invite_token"/>
    <AccountField v-model="values.password" label="密码" name="password" secret :hint="requirements.password"
                  autocomplete="new-password"/>
    <AccountField v-model="values.confirm_password" label="确认密码" name="confirm_password" secret
                  autocomplete="new-password"/>
    <template #footer>
      <AuthFooter destination="login"/>
    </template>
  </AccountForm>
</template>
