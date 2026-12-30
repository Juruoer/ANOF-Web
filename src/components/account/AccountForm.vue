<script setup lang="ts">
import {onBeforeUnmount, ref} from 'vue';
import {ElButton} from 'element-plus';

defineProps<{ submitLabel: string; busy: boolean }>();
const emit = defineEmits<{ submit: [] }>();
const form = ref<HTMLFormElement>();
onBeforeUnmount(() => {
    for (const input of form.value!.querySelectorAll<HTMLInputElement>('input[type=password]')) input.value = '';
});
</script>

<template>
  <div class="account-card">
    <slot name="description"/>
    <form ref="form" method="post" novalidate @submit.prevent="emit('submit')">
      <slot/>
      <ElButton type="primary" native-type="submit" :loading="busy" :disabled="busy">{{ submitLabel }}</ElButton>
    </form>
    <slot name="footer"/>
  </div>
</template>

<style scoped>
.account-card form {
  display: grid;
  gap: 20px;
  margin: 24px 0;
  max-width: 520px;
}

.anonymous-shell .account-card {
  max-width: 440px;
}
</style>
