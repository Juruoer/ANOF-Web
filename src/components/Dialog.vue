<script setup lang="ts">
import {ElButton, ElDialog} from 'element-plus';
import 'element-plus/es/components/dialog/style/css';
import 'element-plus/es/components/overlay/style/css';

const visible = defineModel<boolean>({required: true});
withDefaults(defineProps<{
    title: string;
    cancelLabel?: string;
    confirmLabel?: string;
    confirmDisabled?: boolean;
    busy?: boolean;
    reading?: boolean;
    closeOnClickModal?: boolean;
}>(), {cancelLabel: '取消', confirmLabel: '确认'});
const emit = defineEmits<{ confirm: [] }>();
// The footer submits the form by ID, including when several dialogs are mounted.
const formId = 'dialog-' + crypto.randomUUID();
</script>

<template>
  <ElDialog v-model="visible" :title="title" width="fit-content" class="anof-dialog"
            :close-on-click-modal="!!closeOnClickModal && !busy" :close-on-press-escape="!busy" :show-close="!busy">
    <form :id="formId" :aria-busy="!!(busy || reading)" @submit.prevent="!busy && !reading && !confirmDisabled && emit('confirm')">
      <slot/>
    </form>
    <template #footer>
      <slot name="footer">
        <ElButton :disabled="busy" @click="visible=false">{{ cancelLabel }}</ElButton>
        <ElButton native-type="submit" :form="formId" type="primary" :loading="!!busy" :disabled="busy || reading || confirmDisabled">{{
          confirmLabel
        }}
        </ElButton>
      </slot>
    </template>
  </ElDialog>
</template>

<style scoped>
:global(.anof-dialog) {
  max-width: calc(100% - 2rem);
  overflow-wrap: anywhere;
}

form {
  display: grid;
  gap: 16px;
}

form :deep(input:not([class*="el-"])) {
  max-width: 100%;
}

form :deep(label) {
  display: grid;
  gap: 6px;
}
</style>
