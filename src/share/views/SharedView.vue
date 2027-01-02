<script setup lang="ts">
import {computed, ref, shallowRef, watch} from 'vue';
import {ElButton, ElIcon, ElInput} from 'element-plus';
import {Document, Download, Folder} from '@element-plus/icons-vue';
import type {Capabilities} from '../../server/protocol.ts';
import type {PreviewItem} from '../../preview/navigation.ts';
import PreviewDialog from '../../preview/components/PreviewDialog.vue';
import FileName from '../../preview/components/FileName.vue';
import Dialog from '../../components/Dialog.vue';
import SaveDialog from '../components/SaveDialog.vue';
import {notify} from '../../components/notifications.ts';
import type {DriveApi} from '../../drive/api.ts';
import type {Quota} from '../../drive/protocol.ts';
import DataTable from '../../components/DataTable.vue';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import DirectoryBreadcrumb from '../../components/drive/DirectoryBreadcrumb.vue';
import type {TableOptions} from '../../components/table.ts';
import {formatBytes} from '../../components/quantity.ts';
import type {SharedEntry, SharedNode} from '../access.ts';
import {useVisit} from '../useVisit.ts';

const props = defineProps<{
    capabilities: Capabilities; entry: SharedEntry; epoch: number; displayName: string | undefined;
    drive: DriveApi | null; blocked: boolean; refreshIdentity: () => Promise<void>;
}>();
const emit = defineEmits<{unauthorized: []; quota: [quota: Quota]}>();
const previewDialog = ref<InstanceType<typeof PreviewDialog>>();
const {visit, previewFile, refreshing, unauthorized, sharerName, path, rows, busy, checking, failure, password, challenge, pagination,
    open, browse, download, downloadFiles, start, login, writing} =
    useVisit(() => props.entry, () => props.epoch, props.refreshIdentity, () => previewDialog.value?.item,
        () => emit('unauthorized'));
const table = ref<{deselect(ids: ReadonlySet<string>): void}>();
const saving = shallowRef<SharedNode[]>();
const downloads = shallowRef<SharedNode[]>([]);
const askLogin = ref(false);
const preview = shallowRef<PreviewItem>();
watch(visit, (next, prior) => {
    if (!next || next.root.id !== prior?.root.id || next.viewer !== prior.viewer) preview.value = undefined;
});
watch([() => props.blocked, refreshing], ([blocked, pending]) => {
    if (blocked && !pending) preview.value = undefined;
});

function openFile(node: SharedNode) {
    if (busy.value || checking.value) return;
    if (node.kind === 'directory') void browse([...path.value, node]);
    else if (props.blocked) notify('请先重新核对账户身份。', 'warning');
    else if (props.capabilities.preview) preview.value = previewFile(node, canSave.value ? file => save([file]) : undefined);
}
watch([() => visit.value?.root.id, rows], () => {
    saving.value = undefined;
    downloads.value = [];
    askLogin.value = false;
});

function save(nodes: SharedNode[]) {
    if (!canSave.value || !visit.value || busy.value || checking.value || writing.value) return;
    if (props.blocked) {
        notify('请先重新核对账户身份。', 'warning');
        return;
    }
    if (!props.drive || visit.value.viewer !== 'member') askLogin.value = true;
    else saving.value = nodes;
}

function selectDownloads(nodes: SharedNode[]) {
    downloads.value = nodes.filter(node => node.kind === 'file');
    if (!downloads.value.length) notify('所选项目没有可下载的文件。', 'warning');
}

const canSave = computed(() => props.capabilities.share_save && (!!props.drive || props.capabilities.cookie_login));
const memberName = computed(() => visit.value?.viewer === 'anonymous' ? undefined : props.displayName);
const options = computed<TableOptions<SharedNode>>(() => ({
    label: '分享目录', emptyText: '目录为空。', rows: rows.value, pagination: pagination.value,
    actionsWidth: 260,
    bulk: [
        ...(canSave.value ? [{label: '保存到我的云盘', run: save, allowGuest: true}] : []),
        {label: '下载所选文件', run: selectDownloads, allowGuest: true}
    ],
    columns: [
        {key: 'name', label: '名称', value: node => node.name},
        {key: 'kind', label: '类型', width: 120, value: node => node.kind === 'file' ? '文件' : '目录'},
        {key: 'size', label: '大小', width: 160, value: node => node.size === null ? '—' : formatBytes(node.size)}
    ]
}));
function ancestor(node: SharedNode) {
    const index = path.value.indexOf(node);
    if (index >= 0) void browse(path.value.slice(0, index + 1));
}
</script>

<template>
  <div class="shared">
    <header>
      <h1>ANOF 文件分享</h1>
      <span v-if="sharerName">来自 <bdi>{{ sharerName }}</bdi> 的分享</span>
      <span v-if="memberName">{{ memberName }} 已登录</span>
      <span v-else-if="visit?.viewer==='anonymous'">匿名访问</span>
      <a v-if="memberName || visit?.viewer==='member'" href="#/private/files">进入我的云盘</a>
      <a v-else-if="capabilities.cookie_login" href="#/login">登录</a>
    </header>
    <main :aria-busy="busy">
      <section v-if="failure">
        <h2>暂时无法打开分享</h2>
        <p role="alert">{{ failure }}</p>
        <ElButton v-if="entry.key" @click="start()">重新读取分享</ElButton>
      </section>
      <form v-else-if="challenge" @submit.prevent="open()">
        <h2>此分享需要访问密码</h2>
        <ElInput v-model="password" aria-label="访问密码" placeholder="请输入访问密码" type="password"
                 show-password autocomplete="off" :disabled="busy"/>
        <ElButton type="primary" native-type="submit" :disabled="!password || busy" :loading="busy">访问分享</ElButton>
      </form>
      <Placeholder v-else-if="!visit" :lines="4"/>
      <section v-else-if="visit.root.kind==='file'" class="file">
        <ElIcon :size="52"><Document/></ElIcon>
        <h2>
          <FileName :disabled="!capabilities.preview" :name="visit.root.name" @open="openFile(visit.root)"/>
        </h2>
        <span>{{ formatBytes(visit.root.size!) }}</span>
        <div class="dialog-actions">
          <ElButton v-if="canSave" :disabled="!!checking" @click="save([visit.root])">保存到我的云盘</ElButton>
          <ElButton type="primary" :icon="Download" :loading="!!checking" @click="download(visit.root)">下载</ElButton>
        </div>
      </section>
      <section v-else>
        <div class="path">
          <ElIcon><Folder/></ElIcon>
          <DirectoryBreadcrumb :path="path" aria-label="分享路径" @open="ancestor"/>
          <ElButton v-if="canSave" :disabled="busy || !!checking || !path.length" @click="save([path.at(-1)!])">保存到我的云盘</ElButton>
          <ElButton :disabled="busy || !!checking" @click="start(path)">刷新分享</ElButton>
        </div>
        <DataTable ref="table" :options="options" :loading="busy" :refreshing="!!checking">
          <template #name="{row}">
            <FileName :disabled="row.kind==='file' && !capabilities.preview" :name="row.name" @open="openFile(row)"/>
          </template>
          <template #actions="{row}">
            <ElButton v-if="canSave" @click="save([row])">保存到我的云盘</ElButton>
            <ElButton v-if="row.kind==='directory'" @click="browse([...path, row])">打开目录</ElButton>
            <ElButton v-else :loading="checking===row.id" @click="download(row)">下载</ElButton>
          </template>
        </DataTable>
      </section>
    </main>
    <PreviewDialog v-if="preview" :capabilities="capabilities" ref="previewDialog" :initial="preview" :share="entry.key"
                   :blocked="blocked || refreshing" @close="preview=undefined" @unauthorized="unauthorized"/>
    <Dialog v-if="askLogin" v-model="askLogin" title="保存到我的云盘" confirm-label="前往登录"
            @confirm="askLogin=false; login()">
      <span>请先登录账户。</span>
    </Dialog>
    <Dialog v-if="downloads.length" :model-value="true" @update:model-value="downloads=[]" title="下载所选文件" confirm-label="确认下载"
            @close="downloads=[]" @confirm="downloadFiles(downloads); downloads=[]">
      <span>是否下载 {{ downloads.slice(0, 3).map(n => n.name).join('、') }}{{ downloads.length > 3 ? ' 等' : '' }}
        {{ downloads.length }} 个文件？浏览器可能要求允许多个下载。</span>
    </Dialog>
    <SaveDialog v-if="saving && drive" :drive="drive" :share-id="entry.key" :nodes="saving" :blocked="blocked"
                @writing="writing=$event" @saved="table?.deselect($event)" @quota="emit('quota', $event)"
                @close="saving=undefined"/>
  </div>
</template>

<style scoped>
.shared {
  max-width: 1200px;
  margin: auto;
  padding: 0 var(--workspace-padding);
}
header, .path {
  display: flex;
  align-items: center;
  gap: 16px;
}
h1 { flex: 1; margin: 24px 0; font-size: 24px; }
.path .el-breadcrumb { flex: 1; line-height: 1.6; }
main {
  padding: 32px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  overflow-wrap: anywhere;
}
form, .file {
  display: grid;
  gap: 16px;
  justify-items: center;
  max-width: 420px;
  margin: 48px auto;
}
h2 { margin: 0; font-size: 20px; }
.file .el-icon { color: var(--el-color-primary); }
</style>
