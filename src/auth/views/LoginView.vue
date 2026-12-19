<script setup lang="ts">
import AuthFooter from '../components/AuthFooter.vue';
import AccountField from '../../components/account/AccountField.vue';
import AccountForm from '../../components/account/AccountForm.vue';
import {INVALID_CREDENTIALS, type IdentityStore} from '../store.ts';
import {useAccountForm} from '../useAccountForm.ts';
import {validateLogin, validatePassword} from '../protocol.ts';

const {store} = defineProps<{ store: IdentityStore }>();
const {values, state, busy, submit} = useAccountForm(store, {login: '', password: ''}, ['password']);

function validate(): string[] {
    try {
        validateLogin(values.login);
        validatePassword(values.password);
        return [];
    } catch {
        return [INVALID_CREDENTIALS];
    }
}

function save() {
    return submit(validate, data => store.login(data.login, data.password));
}
</script>

<template>
  <AccountForm submit-label="登录" :busy="busy || state.busy || state.verification !== 'verified'" @submit="save">
    <AccountField v-model="values.login" label="登录名" name="login" autocomplete="username"/>
    <AccountField v-model="values.password" label="密码" name="password" secret autocomplete="current-password"/>
    <template #footer>
      <AuthFooter destination="register"/>
    </template>
  </AccountForm>
</template>
