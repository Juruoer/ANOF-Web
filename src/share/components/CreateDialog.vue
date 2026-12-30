<script setup lang="ts">
import {ref, shallowRef} from 'vue';
import {ElInput, ElButton} from 'element-plus';
import Dialog from '../../components/Dialog.vue';
import {notify} from '../../components/notifications.ts';
import {ApiError, describeFailure} from '../../api/errors.ts';
import {protectedAction} from '../../auth/protected.ts';
import type {Node} from '../../drive/protocol.ts';
import type {ShareApi} from '../api.ts';
import {useDisclosure} from '../useDisclosure.ts';
import LinkDialog from './LinkDialog.vue';

const props = defineProps<{api: ShareApi; node: Node}>();
const emit = defineEmits<{close: []}>();
const days = ref(''), password = ref(''), busy = ref(false);
const result = shallowRef<Awaited<ReturnType<ShareApi['create']>>>();
const {signal, dismiss, renew} = useDisclosure(() => {
    password.value = '';
    result.value = undefined;
    emit('close');
});

function generate() {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
    password.value = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => alphabet[n & 63]).join('');
    renew();
}

async function submit() {
    if (busy.value || signal.aborted) return;
    busy.value = true;
    try {
        const created = await props.api.create(props.node.id, days.value, password.value, signal);
        if (signal.aborted) return;
        password.value = '';
        renew();
        result.value = created;
    } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.kind === 'unknown') {
            dismiss();
            notify('分享创建结果未知，请前往“我的分享”核对，避免重复创建。', 'warning');
        } else if (error instanceof ApiError && (error.kind === 'local' || error.code === 'INVALID_ARGUMENT')) {
            notify('有效天数请留空或填写 1–3650 的整数，且不能超过服务器上限。访问密码请留空或按账户密码规则填写。', 'warning');
        } else notify(describeFailure(error), 'error');
    } finally {
        busy.value = false;
    }
}
</script>

<template>
  <LinkDialog v-if="result" :api="api" :row="result.share" :created="result" @close="dismiss"/>
  <Dialog v-else :model-value="true" title="创建分享" :busy="busy"
          @close="dismiss" @confirm="protectedAction(() => void submit())">
    <strong>{{ node.name }}</strong>
    <span v-if="node.kind==='directory'">分享内容会随目录变化。</span>
    <label>有效天数
      <ElInput v-model="days" aria-label="有效天数" inputmode="numeric" :disabled="busy" placeholder="默认（7 天）"/>
    </label>
    <div class="password">
      <ElInput v-model="password" aria-label="访问密码" type="password" show-password autocomplete="new-password"
               placeholder="访问密码（可选）" :disabled="busy" @input="renew"/>
      <ElButton :disabled="busy" @click="generate">随机生成</ElButton>
    </div>
    <small>密码为 8–64 位，可使用英文字母、数字和 .:@$!%*#_-~?&amp;^，创建后无法回看密码。</small>
  </Dialog>
</template>

<style scoped>
strong, small { max-width: min(28rem, 80vw); }
.password { display: flex; gap: 8px; }
</style>
