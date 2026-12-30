<script setup lang="ts">
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {notify} from '../notifications.ts';
import {computed, ref, shallowRef, onMounted, onBeforeUnmount} from 'vue';
import {ElInput, ElButton} from 'element-plus';
import DestinationPicker from '../drive/DestinationPicker.vue';
import type {DriveApi} from '../../drive/api.ts';
import type {Node, Space} from '../../drive/protocol.ts';
import {validateName} from '../../drive/protocol.ts';
import type {TransferStore} from '../../transfer/store.ts';
import type {Upload} from '../../transfer/protocol.ts';
import {describeFailure} from '../../api/errors.ts';
import {protectedAction} from '../../auth/protected.ts';

const props = defineProps<{
    drive: DriveApi;
    store: TransferStore;
    inDialog?: boolean;
    fixed?: Node | undefined;
    repeat?: Upload | undefined;
}>();
const emit = defineEmits<{
    done: [];
}>();
const files = shallowRef<File[]>([]), names = ref<string[]>([]), target = shallowRef<Node | null>(props.fixed ?? null),
    spaces = shallowRef<Space[]>([]);
const controller = new AbortController();
const loading = ref(!props.fixed);
let alive = true, request = 0;
const fileInput = ref<HTMLInputElement>();
const picker = ref<InstanceType<typeof DestinationPicker>>();

async function refresh() {
    if (props.fixed) return;
    const current = ++request;
    loading.value = true;
    try {
        const result = await props.drive.spaces(controller.signal);
        if (!alive || current !== request) return;
        spaces.value = result;
        await picker.value?.refresh(result);
    } catch (error) {
        if (alive && current === request) {
            target.value = null;
            spaces.value = [];
            notify(describeFailure(error), 'error');
        }
    } finally {
        if (current === request) loading.value = false;
    }
}

onMounted(refresh);
onBeforeUnmount(() => {
    alive = false;
    controller.abort();
    files.value = [];
    names.value = [];
});

function select(selected: File[]) {
    if (props.repeat && selected.length !== 1) {
        notify('重新上传请选择一个文件。', 'warning');
        return;
    }
    files.value = selected;
    names.value = selected.map(f => props.repeat?.name ?? f.name);
}

function choose(event: Event) {
    select(Array.from((event.target as HTMLInputElement).files ?? []));
}

function drop(event: DragEvent) {
    select(Array.from(event.dataTransfer?.files ?? []));
}

function submit() {
    if (loading.value || !files.value.length) return;
    protectedAction(() => {
        try {
            if (!target.value)
                throw Error('请选择目标目录。');
            const selected = files.value.map((file, i) => new File([file], validateName(names.value[i]!), {
                type: file.type,
                lastModified: file.lastModified
            }));
            props.store.enqueue(selected, target.value);
            files.value = [];
            names.value = [];
            if (fileInput.value) fileInput.value.value = '';
            emit('done');
            void props.store.start();
        } catch (e) {
            notify(e instanceof Error ? e.message : describeFailure(e), 'error');
        }
    });
}

defineExpose({refresh, submit, ready: computed(() => !loading.value && !!target.value && !!files.value.length)});
</script>
<template>
  <component :is="inDialog ? 'div' : 'form'" class="upload-fields" @submit.prevent="submit">
    <label>
      选择上传文件
      <input ref="fileInput" type="file" :multiple="!repeat" @change="choose"/>
    </label>
    <div class="upload-drop" @dragover.prevent @drop.prevent="drop">拖放文件到此处，或使用文件选择按钮</div>
    <ul class="upload-file-list" aria-label="本次选择的文件">
      <li v-for="(file,index) in files" :key="index">
        <ElInput v-model="names[index]" :aria-label="`上传名称：${file.name}`" :title="names[index]"/>
      </li>
    </ul>
    <p v-if="fixed">上传位置：{{ fixed.name || '空间根目录' }}</p>
    <DestinationPicker ref="picker" v-else-if="spaces.length" :inert="loading" :api="drive" :spaces="spaces"
                       @select="target=$event"/>
    <fieldset v-else :aria-busy="loading">
      <legend>选择目标目录</legend>
      <Placeholder v-if="loading"/>
      <ElButton v-else @click="refresh">重试</ElButton>
    </fieldset>
    <div v-if="!inDialog" class="dialog-actions">
      <ElButton native-type="submit" type="primary" :disabled="loading||!target||!files.length">确认上传</ElButton>
    </div>
  </component>
</template>

<style scoped>
form.upload-fields {
  display: grid;
  gap: 14px;
  max-width: 680px;
}

.upload-fields > label {
  display: grid;
  gap: 6px;
  font-size: 14px;
}

.upload-file-list {
  max-height: 240px;
  overflow: auto;
  list-style: none;
  padding: 0;
  margin: 12px 0;
}

.upload-file-list li {
  padding: 4px 0;
  min-width: 0;
}

.upload-file-list :deep(input) {
  width: 100%;
  min-width: 0;
  text-overflow: ellipsis;
}
</style>
