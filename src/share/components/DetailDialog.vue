<script setup lang="ts">
import {ref, shallowRef, onBeforeUnmount} from 'vue';
import {ElButton} from 'element-plus';
import Dialog from '../../components/Dialog.vue';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {notify} from '../../components/notifications.ts';
import {dateText} from '../../components/table.ts';
import {describeFailure} from '../../api/errors.ts';
import type {ShareApi} from '../api.ts';
import {states, type Share} from '../protocol.ts';

const props = defineProps<{api: ShareApi; row: Share}>();
const emit = defineEmits<{close: []}>();
const controller = new AbortController();
onBeforeUnmount(() => controller.abort());
const reading = ref(false), info = shallowRef<Share>();
async function read() {
    reading.value = true;
    try {
        const value = await props.api.detail(props.row.id, controller.signal);
        if (!controller.signal.aborted) info.value = value;
    } catch (error) {
        if (!controller.signal.aborted) notify(describeFailure(error), 'error');
    } finally {
        reading.value = false;
    }
}
void read();
</script>

<template>
  <Dialog :model-value="true" title="分享详情" :reading="reading" @close="emit('close')">
    <Placeholder v-if="reading" :lines="5"/>
    <template v-else-if="info">
      <strong>{{ info.kind==='file' ? '文件' : '目录' }}：{{ info.name }}</strong>
      <span>{{ states[info.state] }} · {{ info.password_protected ? '有密码' : '无密码' }}</span>
      <span>创建时间：{{ dateText(info.created_at) }}</span>
      <span>到期时间：{{ dateText(info.expires_at) }}</span>
      <span v-if="info.invalidated_at">失效时间：{{ dateText(info.invalidated_at) }}</span>
      <span>访问 {{ info.access_count }} 次，下载 {{ info.download_count }} 次（仅供参考）</span>
      <small>账户禁用期间暂停访问。分享项目或其上级目录移入回收站后，恢复文件也无法恢复原链接。</small>
    </template>
    <ElButton v-else @click="read">重试</ElButton>
    <template #footer><ElButton @click="emit('close')">关闭</ElButton></template>
  </Dialog>
</template>

<style scoped>
strong, small { max-width: min(26rem, 80vw); }
</style>
