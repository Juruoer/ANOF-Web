<script setup lang="ts">
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {onBeforeUnmount, ref} from 'vue';
import {ElButton, ElInput} from 'element-plus';
import Dialog from '../../components/Dialog.vue';
import {notify} from '../../components/notifications.ts';
import {describeFailure} from '../../api/errors.ts';
import type {User} from '../../auth/protocol.ts';
import type {AdminApi} from '../api.ts';
import {changed, loadResources, saveResources, type Resource} from '../resources.ts';

const {api, user} = defineProps<{api: AdminApi; user?: User}>();
const emit = defineEmits<{close: []}>();
const sections = ref<Resource[]>([]);
const saving = ref(false), loading = ref(false);
const groups = user ? ['个人空间配额', '公共空间贡献配额', '上传并发', '下载并发', '账户速率'] : ['用户默认速率'];
const controller = new AbortController();
const signal = controller.signal;
onBeforeUnmount(() => controller.abort());

async function read() {
    loading.value = true;
    try {
        const result = await loadResources(api, user?.id ?? null, signal);
        if (!signal.aborted) sections.value = result;
    } catch (error) {
        if (!signal.aborted) {
            notify(describeFailure(error), 'error');
        }
    } finally {
        if (!signal.aborted) loading.value = false;
    }
}
void read();

async function save() {
    if (saving.value || signal.aborted) return;
    saving.value = true;
    try {
        const failure = await saveResources(sections.value, signal);
        if (signal.aborted) return;
        if (failure) notify(failure, 'error');
        else {
            notify(user ? '用户资源已更新。' : '用户默认速率已更新。', 'success');
            emit('close');
        }
    } catch (error) {
        if (!signal.aborted) notify(describeFailure(error), 'error');
    } finally {
        saving.value = false;
    }
}
</script>

<template>
  <Dialog :model-value="true" :title="user ? '资源管理 · ' + user.login : '修改用户默认速率'"
          :busy="saving" :reading="loading" :confirm-disabled="!sections.some(changed) || sections.some(s => s.blocked)"
          @close="controller.abort(); emit('close')" @confirm="save">
    <div v-if="loading" class="resources" aria-hidden="true">
      <fieldset v-for="group in groups" :key="group">
        <legend>{{ group }}</legend>
        <Placeholder :lines="2"/>
      </fieldset>
    </div>
    <ElButton v-else-if="!sections.length" @click="read">重试</ElButton>
    <div v-else class="resources">
      <fieldset v-for="section in sections" :key="section.title" :disabled="saving">
        <legend>{{ section.title }} <strong>{{ section.status }}</strong></legend>
        <div class="inputs">
          <label v-for="(label, index) in section.labels" :key="label">
            {{ label }}
            <ElInput v-model="section.draft[index]" :aria-label="label" :disabled="saving" inputmode="numeric"
                     :placeholder="section.kind === 'quota' ? '' : '默认'" :maxlength="19"/>
          </label>
        </div>
        <small>{{ section.current.hint }}</small>
      </fieldset>
      <small>下载和预览共用下载并发与速率。</small>
      <small v-if="user">并发可填 1～16，留空使用默认值。</small>
      <small>速率单位为 KiB/s，留空使用默认值，0 表示不限速，最大值为 1048576。</small>
    </div>
  </Dialog>
</template>

<style scoped>
.resources {
  width: min(28rem, 70vw);
  display: grid;
  gap: 10px;
  max-height: 60vh;
  overflow: auto;
  padding: 4px;
}
.inputs {
  display: flex;
  gap: 16px;
  margin-bottom: 6px;
}
.inputs label { flex: 1; }
strong { color: var(--el-color-primary); }
small { color: var(--muted); }
</style>
