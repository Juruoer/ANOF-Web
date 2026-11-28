<script setup lang="ts">
import {ref} from 'vue';
import {ElInput} from 'element-plus';
import OperationDialog, {type Operation} from '../OperationDialog.vue';
import DestinationPicker from './DestinationPicker.vue';
import type {DriveApi} from '../../drive/api.ts';
import {validateName, type Node, type Space} from '../../drive/protocol.ts';

export interface DriveOperation extends Omit<Operation, 'action'> {
    name?: string;
    spaces?: Space[];
    action: (name: string, target: Node | null) => Promise<unknown>;
}

const props = defineProps<{ operation: DriveOperation; drive: DriveApi }>();
const emit = defineEmits<{ close: [] }>();
const name = ref(props.operation.name ?? '');
const target = ref<Node | null>(null);

function submit() {
    if (props.operation.name !== undefined) validateName(name.value);
    if (props.operation.spaces && !target.value) throw Error('请选择目标目录。');
    return props.operation.action(name.value, target.value);
}
</script>

<template>
  <OperationDialog :operation="{ ...operation, action: submit }" :confirm-disabled="!!operation.spaces && !target"
                   @close="emit('close')">
    <label v-if="operation.name !== undefined">
      名称
      <ElInput v-model="name" aria-label="名称" :maxlength="255"/>
    </label>
    <DestinationPicker v-if="operation.spaces" :api="drive" :spaces="operation.spaces" @select="target=$event"/>
  </OperationDialog>
</template>
