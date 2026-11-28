<script setup lang="ts">
defineProps<{ destination: 'login' | 'register' }>();
</script>

<template>
  <p v-if="destination==='login'" class="form-footer">已有账户？ <a href="#/login">前往登录</a></p>
  <p v-else class="form-footer">还没有账户？ <a href="#/register">前往注册</a></p>
</template>

<style scoped>
.form-footer {
  font-size: 14px;
  text-align: center;
}
</style>
