<script setup lang="ts">
import {watch, triggerRef, computed, ref, shallowRef, onBeforeUnmount} from 'vue';
import Dialog from '../../components/Dialog.vue';
import {ElButton, ElInput} from 'element-plus';
import OperationDialog from '../../components/OperationDialog.vue';
import type {Operation} from '../../components/OperationDialog.vue';
import LimitsDialog from '../components/LimitsDialog.vue';
import {notify} from '../../components/notifications.ts';
import {describeFailure} from '../../api/errors.ts';
import type {User} from '../../auth/protocol.ts';
import type {AdminApi} from '../api.ts';
import {AdminStore} from '../store.ts';
import {inputInteger} from '../protocol.ts';
import type {ManagedQuota} from '../protocol.ts';

const props = defineProps<{
    api: AdminApi;
    section: 'users' | 'invites' | 'space';
}>();
const operation = shallowRef<Operation | null>(null), quota = shallowRef<{
        title: string;
        value: ManagedQuota;
    } | null>(null), budget = ref(false), inviting = ref(false), count = ref('1'), seconds = ref('604800'),
    secret = ref('');
const store = new AdminStore(props.api);
const s = shallowRef(store);
watch(() => s.value.loading || s.value.writing ? '' : s.value.notice, message => {
    if (message) notify(message, store.error ? 'error' : 'info');
}, {flush: 'sync'});
const busy = computed(() => s.value.loading || s.value.writing);
let alive = true;
let readEpoch = 0;
const controller = new AbortController();
store.onChange = () => {
    triggerRef(s);
    if (!store.secretId)
        secret.value = '';
};

function clearSecret() {
    secret.value = '';
    store.clearSecret();
}

const hidden = () => {
    if (document.visibilityState === 'hidden')
        clearSecret();
};
document.addEventListener('visibilitychange', hidden);
window.addEventListener('pagehide', clearSecret);
onBeforeUnmount(() => {
    alive = false;
    controller.abort();
    readEpoch++;
    secret.value = '';
    document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('pagehide', clearSecret);
    store.destroy();
});
defineExpose({busy, refresh: () => store.refresh()});
void store.go({kind: props.section});

function confirm(title: string, message: string, label: string, action: () => Promise<unknown>) {
    clearSecret();
    operation.value = {title, message, label, action};
}

async function openQuota(user: User, contribution = false) {
    const epoch = ++readEpoch;
    try {
        const detail = await s.value.api.user(user.id, controller.signal);
        const space = contribution ? await s.value.api.publicSpace(controller.signal) : detail.private_space_id;
        const value = await s.value.api.quota({space, user: contribution ? user.id : null}, controller.signal);
        if (alive && epoch === readEpoch)
            quota.value = {title: `${user.login} · ${contribution ? '公共贡献配额' : '私有空间配额'}`, value};
    } catch (e) {
        if (alive)
            notify(describeFailure(e), 'error');
    }
}

const context = {s, confirm, openQuota, isAlive: () => alive};

async function createInvite() {
    try {
        const max = inputInteger(count.value, 10000), expiry = inputInteger(seconds.value, 2592000);
        inviting.value = false;
        await s.value.createInvite(max, expiry);
    } catch (e) {
        notify(describeFailure(e), 'error');
    }
}

async function saveQuota(values: string[]) {
    const before = quota.value!.value;
    await s.value.run(() => s.value.api.setQuota(before, values[0]!, values[1]!), '配额上限已更新。');
    quota.value = null;
}
</script>
<template>
  <div class="admin" :aria-busy="busy">
    <p v-if="busy">{{ s.writing ? '正在处理，请勿重复提交。' : '正在读取…' }}</p>
    <template v-else>
      <aside v-if="s.hasSecret||secret" class="handover">
        <strong>一次性邀请交接</strong>
        <template v-if="secret">
          <label>
            一次性邀请码
            <input :value="secret" readonly autocomplete="off" :spellcheck="false"/>
          </label>
          <ElButton @click="clearSecret">已完成交接，清除秘密</ElButton>
        </template>
        <template v-else>
          <p>邀请 ID：{{ s.secretId }}</p>
          <p>两分钟、隐藏页面或离开后清除。</p>
          <ElButton @click="secret=s.takeSecret()">显示一次性邀请码</ElButton>
          <ElButton @click="clearSecret">放弃展示并清除</ElButton>
        </template>
      </aside>
      <template v-if="!s.error">
        <slot name="users" v-if="section==='users'" :context="context"/>
        <slot name="invites" v-else-if="section==='invites'" :context="context"
              :onInvite="() => inviting=true"/>
        <slot name="space" v-else-if="s.quota && s.storage" :quota="s.quota" :storage="s.storage"
              :onQuota="() => quota={title:'公共空间配额',value:s.quota!}" :onBudget="() => budget=true"/>
      </template>
    </template>
    <OperationDialog v-if="operation" :operation="operation" @close="operation=null"/>
    <LimitsDialog v-if="quota" :title="quota.title" :quota="quota.value.quota"
                  :fields="[['字节上限',quota.value.quota.limit.bytes],['节点上限',quota.value.quota.limit.nodes]]"
                  :save="saveQuota" @close="quota=null"/>
    <LimitsDialog v-if="budget&&s.storage" title="修改内容预算"
                  :fields="[['内容预算（字节）',s.storage.content_budget_bytes]]"
                  :save="async values=>{await s.run(()=>s.api.setStorage(s.storage!,values[0]!), '内容预算已更新。');budget=false;}"
                  @close="budget=false"/>
    <Dialog v-model="inviting" title="创建邀请" @confirm="createInvite">
      <label>
        最多使用次数（1–10000）
        <ElInput v-model="count" aria-label="最多使用次数（1–10000）" inputmode="numeric" :maxlength="5"/>
      </label>
      <label>
        有效期秒数（1–2592000）
        <ElInput v-model="seconds" aria-label="有效期秒数（1–2592000）" inputmode="numeric" :maxlength="7"/>
      </label>
    </Dialog>
  </div>
</template>

<style scoped>
.handover {
  margin: 20px 0;
  padding: 20px;
  background: var(--anof-light-palette-39-color);
  border: 1px solid var(--anof-light-palette-40-color);
  border-radius: 8px;
}

.handover input {
  max-width: 100%;
}

</style>
