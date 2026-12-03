<script setup lang="ts">
import {ref} from 'vue';
import Dialog from '../../components/Dialog.vue';
import AccountField from '../../components/account/AccountField.vue';
import {notify} from '../../components/notifications.ts';
import {validatePassword} from '../../auth/protocol.ts';
import {requirements} from '../../auth/validation.ts';
import {protectedAction} from '../../auth/protected.ts';

defineProps<{title: string; passwordLabel: string}>();
const emit = defineEmits<{close: []; submit: [password: string]}>();
const password = ref('');
const submitted = ref(false);

function close() {
    password.value = '';
    emit('close');
}

function confirm() {
    if (submitted.value) return;
    protectedAction(() => {
        try {
            validatePassword(password.value);
        } catch {
            notify(requirements.password, 'warning');
            return;
        }
        submitted.value = true;
        emit('submit', password.value);
        close();
    });
}
</script>

<template>
  <Dialog :model-value="true" :title="title" confirm-label="确认注销" :confirm-disabled="!password || submitted"
          @update:model-value="close" @confirm="confirm">
    <slot/>
    <p>注销后上传到私人空间内的所有文件将被清理，上传到公共空间内的文件可能被清理或保留。</p>
    <AccountField v-model="password" :label="passwordLabel" name="deletion-password" secret
                  autocomplete="current-password"/>
  </Dialog>
</template>
