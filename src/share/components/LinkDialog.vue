<script setup lang="ts">
import {computed, ref, shallowRef} from 'vue';
import {ElButton, ElInput} from 'element-plus';
import Dialog from '../../components/Dialog.vue';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {dateText} from '../../components/table.ts';
import {notify} from '../../components/notifications.ts';
import {describeFailure} from '../../api/errors.ts';
import type {ShareApi} from '../api.ts';
import {states, type Link, type Share} from '../protocol.ts';
import {useDisclosure} from '../useDisclosure.ts';

const props = defineProps<{api: ShareApi; row: Share; created?: Link & {password: string}}>();
const emit = defineEmits<{close: []}>();
const {signal, dismiss} = useDisclosure(() => emit('close'));
const result = shallowRef<Link | undefined>(props.created);
const reading = ref(false);
const url = computed(() => result.value ? location.origin + '/#/shared/' + result.value.share.id + '.' + result.value.token : '');
const info = computed(() => {
    if (!result.value) return '';
    const {share} = result.value;
    return [share.name, url.value, '到期时间：' + dateText(share.expires_at),
        ...(props.created?.password ? ['访问密码：' + props.created.password] : [])].join('\n');
});
async function read() {
    reading.value = true;
    try {
        const value = await props.api.reveal(props.row, signal);
        if (!signal.aborted) result.value = value;
    } catch (error) {
        if (!signal.aborted) notify(describeFailure(error), 'error');
    } finally {
        reading.value = false;
    }
}
if (!result.value) void read();

async function copy(value: string) {
    if (signal.aborted) return;
    try {
        await navigator.clipboard.writeText(value);
        if (!signal.aborted) notify('已复制。', 'success');
    } catch {
        if (!signal.aborted) notify('复制失败，请手动选择并复制。', 'warning');
    }
}
</script>

<template>
  <Dialog :model-value="true" title="分享链接" :reading="reading" @close="dismiss">
    <Placeholder v-if="reading" :lines="3"/>
    <template v-else-if="result">
      <strong>{{ result.share.name }}</strong>
      <span>状态：{{ states[result.share.state] }}　到期时间：{{ dateText(result.share.expires_at) }}</span>
      <ElInput aria-label="分享链接" :model-value="url" readonly type="textarea" :rows="3"/>
      <span v-if="created?.password" class="password">访问密码：{{ created.password }}</span>
      <span v-else-if="result.share.password_protected">此分享需要密码，无法回看密码。</span>
    </template>
    <ElButton v-else @click="read">重试</ElButton>
    <template #footer>
      <ElButton @click="dismiss">关闭</ElButton>
      <ElButton :disabled="!result" @click="copy(url)">复制链接</ElButton>
      <ElButton type="primary" :disabled="!result" @click="copy(info)">复制分享信息</ElButton>
    </template>
  </Dialog>
</template>

<style scoped>
strong { max-width: min(32rem, 80vw); }
.password { user-select: all; }
</style>
