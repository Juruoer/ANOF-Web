<script setup lang="ts">
import {ref} from 'vue';
import Dialog from './Dialog.vue';
import {describeFailure} from '../api/errors.ts';
import {notify} from './notifications.ts';
import {protectedAction} from '../auth/protected.ts';

export interface Operation {
    title: string;
    message?: string;
    label: string;
    action: () => Promise<unknown>;
}

const props = defineProps<{
    operation: Operation;
    confirmDisabled?: boolean;
}>();
const emit = defineEmits<{
    close: [];
}>();
const visible = ref(true), busy = ref(false);

function submit() {
    if (busy.value) return;
    protectedAction(() => {
        try {
            const result = props.operation.action();
            busy.value = true;
            void result.catch(cause => notify(describeFailure(cause), 'error')).finally(() => emit('close'));
        } catch (cause) {
            notify(describeFailure(cause), 'error');
        }
    });
}
</script>
<template>
  <Dialog v-model="visible" :title="operation.title" :confirm-label="operation.label" :busy="busy"
          :confirm-disabled="!!confirmDisabled" @confirm="submit" @close="emit('close')">
    <p v-if="operation.message">{{ operation.message }}</p>
    <slot/>
  </Dialog>
</template>
