<script setup lang="ts">
import {onMounted, ref} from 'vue';
import type {DriveApi} from '../../drive/api.ts';
import type {TransferStore} from '../store.ts';
import {notify} from '../../components/notifications.ts';
import UploadForm from '../../components/upload/UploadForm.vue';

defineProps<{ drive: DriveApi; store: TransferStore }>();
const form = ref<InstanceType<typeof UploadForm>>();
defineExpose({refresh: () => form.value?.refresh()});
onMounted(() => {
    if (!navigator.locks) notify('浏览器不支持 Web Locks，已禁用上传写入和恢复。', 'warning');
});
</script>

<template>
  <div class="transfers" aria-label="上传管理">
    <UploadForm ref="form" :drive="drive" :store="store"
                @done="notify('正在准备文件，服务器接纳后将出现在上传历史。')"/>
  </div>
</template>

<style scoped>
.transfers {
  font-size: 14px;
}
</style>
