<script setup lang="ts">
import {ElInput} from 'element-plus';

const props = defineProps<{
    label: string;
    name: string;
    modelValue: string;
    secret?: boolean;
    hint?: string;
    autocomplete?: string;
    limit?: number;
}>();
const emit = defineEmits<{
    'update:modelValue': [
        value: string
    ];
}>();
const bytes = (value: string) => new TextEncoder().encode(value).length;

function update(value: string) {
    if (props.limit === undefined || bytes(value) <= props.limit)
        emit('update:modelValue', value);
}
</script>
<template>
  <div class="form-field">
    <label :for="`account-${name}`">{{ label }}</label>
    <ElInput :id="`account-${name}`" :name="name" :type="secret?'password':'text'"
             :autocomplete="autocomplete??'off'"
             :model-value="modelValue" :aria-describedby="hint?`hint-${name}`:undefined"
             @update:model-value="update">
      <template v-if="limit" #suffix>
        <span class="input-count">{{ bytes(modelValue) }}/{{ limit }}</span>
      </template>
    </ElInput>
    <p v-if="hint" :id="`hint-${name}`" class="field-hint">{{ hint }}</p>
  </div>
</template>

<style scoped>
.form-field {
  display: grid;
  gap: 7px;
}

.form-field > label {
  font-size: 14px;
  font-weight: 550;
}

.field-hint {
  font-size: 12px;
  color: var(--anof-light-muted-color);
  margin: 0;
  line-height: 1.6;
}

.input-count {
  font-size: 12px;
  color: var(--muted);
}
</style>
