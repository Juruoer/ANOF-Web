<script setup lang="ts">
import {notify} from '../../components/notifications.ts';
import {ref} from 'vue';
import Dialog from '../../components/Dialog.vue';
import {ElInput} from 'element-plus';
import type {Quota} from '../../drive/protocol.ts';
import {formatBytes} from '../../components/quantity.ts';
import {inputQuantity} from '../protocol.ts';
import {describeFailure} from '../../api/errors.ts';
import {protectedAction} from '../../auth/protected.ts';

const props = defineProps<{
    title: string;
    fields: [
        string,
        string
    ][];
    quota?: Quota;
    save: (values: string[]) => Promise<void>;
}>();
const emit = defineEmits<{
    close: [];
}>();
const visible = ref(true), values = ref(props.fields.map(f => f[1])), busy = ref(false);

function submit() {
    if (busy.value)
        return;
    let checked: string[];
    try {
        checked = values.value.map(inputQuantity);
    } catch (e) {
        notify(describeFailure(e), 'error');
        return;
    }
    protectedAction(() => {
        busy.value = true;
        void props.save(checked).then(() => {
            visible.value = false;
        }).catch(e => {
            notify(describeFailure(e), 'error');
        }).finally(() => {
            busy.value = false;
        });
    });
}
</script>
<template>
  <Dialog v-model="visible" :title="title" :busy="busy" @confirm="submit" @closed="emit('close')">
    <dl v-if="quota">
      <template
              v-for="[label,value] in [['上限',quota.limit],['已用',quota.used],['预留',quota.reserved]] as const"
              :key="label">
        <dt>{{ label }}</dt>
        <dd>{{ formatBytes(value.bytes) }} / {{ value.nodes }} 个节点</dd>
      </template>
    </dl>
    <label v-for="(field,index) in fields" :key="field[0]">
      {{ field[0] }}
      <ElInput v-model="values[index]" :aria-label="field[0]" inputmode="numeric" :maxlength="19"/>
    </label>
  </Dialog>
</template>

<style scoped>
dl {
  display: grid;
  grid-template-columns: 130px minmax(0, 1fr);
  gap: 8px;
  font-size: 14px;
}

dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
