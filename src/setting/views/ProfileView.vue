<script setup lang="ts">
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {ElButton, ElTooltip} from 'element-plus';
import DeletionDialog from '../components/DeletionDialog.vue';
import {profilePolicies, rateText} from '../policies.ts';
import {describeFailure} from '../../api/errors.ts';
import {notify} from '../../components/notifications.ts';
import {ref, watch, shallowRef, onBeforeUnmount} from 'vue';
import AccountField from '../../components/account/AccountField.vue';
import Dialog from '../../components/Dialog.vue';
import type {IdentityStore} from '../../auth/store.ts';
import {useAccountForm} from '../../auth/useAccountForm.ts';
import {requirements} from '../../auth/validation.ts';
import {validateDisplayName} from '../../auth/protocol.ts';

const {store} = defineProps<{ store: IdentityStore }>();
const {values, state, busy, submit} = useAccountForm(store, {display_name: store.state.user?.display_name ?? ''}, []);
watch(() => state.value.user?.display_name, (name, previous) => {
    if (name !== undefined && values.display_name === previous) values.display_name = name;
});

const policy = shallowRef<Awaited<ReturnType<typeof profilePolicies>>>();
const loading = ref(false);
let request: AbortController | undefined;

async function readPolicies() {
    const user = state.value.user;
    if (!user || state.value.verification !== 'verified') return;
    request?.abort();
    const controller = new AbortController();
    request = controller;
    loading.value = true;
    try {
        const result = await profilePolicies(store.api, user.instance_id, user.id, controller.signal);
        if (!controller.signal.aborted) policy.value = result;
    } catch (error) {
        if (!controller.signal.aborted) {
            policy.value = undefined;
            notify(describeFailure(error), 'error');
        }
    } finally {
        if (controller === request) loading.value = false;
    }
}

watch(() => state.value.verification, verification => {
    if (verification === 'verified') void readPolicies();
    else request?.abort();
}, {immediate: true});
onBeforeUnmount(() => request?.abort());
defineExpose({busy: loading, async refresh() {
    await store.refreshProfile();
    await readPolicies();
}});

const editing = ref(false), deleting = ref(false);
function editName() {
    values.display_name = state.value.user?.display_name ?? '';
    editing.value = true;
}

function validate(): string[] {
    try {
        validateDisplayName(values.display_name);
        return [];
    } catch {
        return [requirements.display_name];
    }
}

function save() {
    return submit(validate, async data => {
        if (await store.updateName(data.display_name)) editing.value = false;
        if (store.state.verification === 'verified' && store.state.user) values.display_name = store.state.user.display_name;
    });
}
</script>

<template>
  <dl :aria-busy="loading" v-if="state.user" class="account-facts">
    <dt>登录名</dt>
    <dd>{{ state.user.login }}</dd>
    <dt>显示名称</dt>
    <dd>{{ state.user.display_name }}</dd>
    <dt>角色</dt>
    <dd>{{ state.user.role === 'administrator' ? '管理员' : '成员' }}</dd>
    <template v-if="!policy && loading">
      <template v-for="label in ['上传并发上限','下载并发上限','账户上传速率','账户下载速率','上传登记容量']" :key="label">
        <dt>{{ label }}</dt><dd><Placeholder/></dd>
      </template>
    </template>
    <template v-else-if="policy">
      <dt>上传并发上限</dt><dd>{{ policy.upload.effective }} 个文件</dd>
      <dt>
        <ElTooltip placement="top" :trigger="['hover','focus']" content="下载和预览共用下载并发与速率。">
          <span tabindex="0" class="capacity-help">下载并发上限</span>
        </ElTooltip>
      </dt>
      <dd>{{ policy.download.effective }} 个请求</dd>
      <dt>账户上传速率</dt><dd>{{ rateText(policy.speed.effective.upload_kib_s) }}</dd>
      <dt>账户下载速率</dt><dd>{{ rateText(policy.speed.effective.download_kib_s) }}</dd>
      <dt>
        <ElTooltip placement="top" :trigger="['hover','focus']">
          <template #content>
            同时上传的文件较多时，服务器会先登记一部分。<br/>
            已登记的文件上传完成或取消后，页面会按顺序登记其余文件。<br/>
            可在上传面板查看待登记文件。刷新或关闭页面会清空待登记队列。
          </template>
          <span tabindex="0" class="capacity-help">上传登记容量</span>
        </ElTooltip>
      </dt>
      <dd>{{ policy.capacity.active }} / {{ policy.capacity.activeLimit }}<span v-if="policy.capacity.instanceActiveLimit">（实例上限 {{ policy.capacity.instanceActiveLimit }}）</span></dd>
    </template>
  </dl>
  <ElButton v-if="!policy && !loading && state.verification==='verified'" @click="readPolicies">重新读取传输配置</ElButton>
  <ElButton :disabled="busy || state.busy || state.verification !== 'verified'" @click="editName">修改显示名称</ElButton>
  <ElButton v-if="state.user?.role === 'member'" type="danger" plain
            :disabled="busy || state.busy || state.verification !== 'verified'" @click="deleting=true">永久注销账户</ElButton>
  <Dialog v-if="editing" v-model="editing" append-to-body title="修改显示名称" cancel-label="取消修改" confirm-label="确认修改"
          :busy="busy" :confirm-disabled="state.busy || state.verification !== 'verified'" @confirm="save">
    <AccountField v-model="values.display_name" label="新的显示名称" name="display_name"
                  :hint="requirements.display_name" :limit="128"/>
    <ElButton v-if="state.verification==='failed'" :disabled="state.busy" @click="store.refresh()">重新核对身份</ElButton>
  </Dialog>
  <DeletionDialog v-if="deleting" title="永久注销账户" password-label="当前密码"
                  @close="deleting=false" :submit="password => store.deleteAccount(password)"/>
</template>

<style scoped>
.account-facts {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  gap: 12px;
  font-size: 14px;
}

.capacity-help {
  cursor: help;
  text-decoration: underline dotted;
  text-underline-offset: 4px;
}

.account-facts dt {
  color: var(--anof-light-palette-24-color);
}

.account-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
