<script setup lang="ts">
import type {Capabilities} from '../../server/protocol.ts';
import PreviewDialog from '../../preview/components/PreviewDialog.vue';
import {previewItem, type PreviewItem} from '../../preview/navigation.ts';
import FileName from '../../preview/components/FileName.vue';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import UploadDialog from '../../components/upload/UploadDialog.vue';
import type {TransferStore} from '../../transfer/store.ts';
import {ElButton} from 'element-plus';
import DirectoryBreadcrumb from '../../components/drive/DirectoryBreadcrumb.vue';
import DriveOperationDialog from '../../components/drive/DriveOperationDialog.vue';
import DataTable from '../../components/DataTable.vue';
import CreateDialog from '../../share/components/CreateDialog.vue';
import {ShareApi} from '../../share/api.ts';
import {computed, shallowRef, watch} from 'vue';
import {publicationRefresh} from '../publication.ts';
import {downloadFile, requestDownload} from '../download.ts';
import {cursorPagination, dateText, type TableOptions, type RowAction} from '../../components/table.ts';
import {formatBytes} from '../../components/quantity.ts';
import {notify} from '../../components/notifications.ts';
import {canEdit, type Node} from '../protocol.ts';
import type {DrivePageContext} from '../page.ts';

const {context, transfers, blocked, verificationFailed, capabilities} = defineProps<{
    capabilities: Capabilities; context: DrivePageContext; transfers: TransferStore; blocked: boolean; verificationFailed: boolean;
}>();
const {s, space, busy, loading, error, operation, uploadTarget, confirm, upload, showOperation, afterCopy} = context;
const store = s.value;
const sharing = shallowRef<Node>();
const shareApi = new ShareApi(store.api.client);
watch([() => blocked, () => s.value.route], () => { sharing.value = undefined; });

function canShare(node: Node) {
    return capabilities.sharing && space.value?.kind === 'private' && node.space_id === space.value.id && canEdit(node, space.value, store.api.user);
}

watch([() => transfers, () => blocked, () => s.value.viewVersion],
    ([source, gated], _, cleanup) => {
        const route = store.route;
        if (gated || (route.kind !== 'directory' && route.kind !== 'search')) return;
        const refresh = publicationRefresh(store, () => notify('上传后未能更新文件列表，请刷新页面。', 'warning'));
        const unsubscribe = source.onPublished(refresh.published);
        const stop = watch(busy, refresh.schedule);
        cleanup(() => {
            unsubscribe();
            stop();
            refresh.dispose();
        });
    }, {immediate: true, flush: 'sync'});

const preview = shallowRef<PreviewItem>();
watch([() => verificationFailed, () => s.value.viewVersion], () => { preview.value = undefined; });

function openFile(file: Node) {
    if (busy.value || blocked) return;
    const {route, directory, sort, nodes, cursor, previous, next} = store;
    if (file.kind === 'directory') {
        void store.go({kind: 'directory', space: file.space_id, node: file.id});
        return;
    }
    if (!capabilities.preview || (route.kind !== 'search' && !directory)) return;
    preview.value = previewItem<Node>({
        read: (cursor, signal) => route.kind === 'search'
            ? store.api.search(route.space, route.query, cursor, signal, sort)
            : store.api.children(directory!, cursor, signal, sort),
        show(page) {
            if (store.route === route && store.sort === sort) void store.returnFromPreview(page.cursor, page.previous);
        },
        download: node => downloadFile(node.id),
        action: node => canShare(node) ? {label: '分享', run: () => { sharing.value = node; }} : undefined
    }, {items: nodes, cursor, previous, next_cursor: next}, file);
}

function copyLabel(node: Node) {
    return node.kind === 'directory' ? '复制目录' : '复制文件';
}

function copy(node: Node) {
    showOperation({
        title: copyLabel(node),
        name: node.name,
        label: '复制到所选目录',
        spaces: store.spaces,
        action: async (name, target) => {
            const origin = location.hash;
            await store.copy(node, target!, name);
            afterCopy(origin);
        }
    });
}

function edit(node: Node, move = false) {
    showOperation({
        title: move ? `移动：${node.name}` : `重命名：${node.name}`,
        name: node.name,
        label: move ? '移动到所选目录' : '确认',
        ...(move ? {spaces: [space.value!]} : {}),
        action: (name, target) => store.mutate(() => store.api.update(node, name, target ?? undefined),
            [() => store.api.node(node.id)], move ? '节点已移动。' : '名称已更新。',
            target ? {kind: 'directory', space: target.space_id, node: target.id} : store.route)
    });
}

function remove(node: Node) {
    const after = node.id === s.value.directory?.id ? {
        kind: 'directory' as const,
        space: node.space_id,
        node: node.parent_id!
    } : s.value.route;
    confirm(`移入回收站：${node.name || '当前目录'}`, '条目及子项将进入回收站，仍占用配额。', '确认移入回收站', () => s.value.mutate(() => s.value.api.remove(node), [() => s.value.api.trashList(node.space_id, undefined, undefined, node.id)], '已移入回收站，仍占用配额。', after));
}

function nodeActions(node: Node): RowAction[] {
    const actions: RowAction[] = node.kind === 'directory' ? [{
        label: '打开目录', run: () => {
            void s.value.go({kind: 'directory', space: node.space_id, node: node.id});
        }
    }] : [{label: '下载', run: () => downloadFile(node.id)}, {label: '预览', run: () => openFile(node)}];
    if (canShare(node)) actions.push({label: '分享', run: () => { sharing.value = node; }});
    if (node.parent_id) actions.push({label: copyLabel(node), run: () => copy(node)});
    if (s.value.route.kind === 'search' && node.parent_id)
        actions.push({
            label: '打开所在目录', run: () => {
                void s.value.go({kind: 'directory', space: node.space_id, node: node.parent_id!});
            }
        });
    if (space.value && canEdit(node, space.value, s.value.api.user))
        actions.push({label: '重命名', run: () => edit(node)}, {
            label: '移动',
            run: () => edit(node, true)
        }, {label: '移入回收站', run: () => remove(node)});
    return actions;
}

const fileOptions = computed<TableOptions<Node>>(() => ({
    label: '文件列表',
    emptyText: '没有可显示的文件或目录。',
    pagination: cursorPagination(s.value),
    rows: s.value.nodes,
    sort: s.value.sort,
    onSort: sort => {
        void s.value.setSort(sort);
    },
    columns: [
        {key: 'name', label: '名称', sortable: true, value: n => n.name}, {
            key: 'kind',
            label: '类型',
            sortable: true,
            width: 90,
            value: n => n.kind === 'file' ? '文件' : '目录'
        },
        {
            key: 'size',
            label: '大小',
            sortable: true,
            width: 110,
            value: n => n.size === undefined ? '—' : formatBytes(n.size)
        },
        {
            key: 'created_at',
            label: '创建时间',
            sortable: true,
            width: 175,
            value: n => dateText(n.created_at)
        }, {key: 'updated_at', label: '修改时间', sortable: true, width: 175, value: n => dateText(n.updated_at)},
    ],
    actions: nodeActions,
    bulk: [
        {
            label: '移动所选项', run: nodes => {
                showOperation({
                    title: '批量移动',
                    message: `移动 ${nodes.length} 项，保留各自名称，各项独立生效。`,
                    spaces: [space.value!],
                    label: '移动到所选目录',
                    action: (_, target) => s.value.batchNodes(nodes, target!)
                });
            }
        },
        {
            label: '下载所选文件', run: nodes => {
                const files = nodes.filter(n => n.kind === 'file');
                if (!files.length) {
                    notify('所选项目没有可下载的文件。', 'warning');
                    return;
                }
                confirm('下载所选文件', `是否下载 ${files.slice(0, 3).map(n => n.name).join('、')}${files.length > 3 ? ' 等' : ''} ${files.length} 个文件？浏览器可能要求允许多个下载。`, '确认下载', async () => {
                    for (const file of files) {
                        requestDownload(file.id);
                    }
                    notify(`已发起 ${files.length} 个文件的下载请求，请在浏览器中查看；若被阻止，可逐个下载。`);
                });
            }
        },
        {
            label: '将所选项移入回收站',
            run: nodes => confirm('批量移入回收站', `将依次处理 ${nodes.length} 项，各项独立生效。`, '确认批量移入回收站', () => s.value.batchNodes(nodes))
        },
    ]
}));

function mkdir() {
    const directory = s.value.directory!;
    showOperation({
        title: '新建目录',
        name: '',
        label: '确认',
        action: name => s.value.mutate(() => s.value.api.mkdir(directory, name), [() => s.value.api.children(directory)], '目录已创建。', s.value.route)
    });
}
</script>

<template>
  <div class="drive" :aria-busy="busy">
    <ElButton v-if="error" @click="context.refresh">重试</ElButton>
    <template v-else>
      <fieldset v-if="!s.directory && loading && s.route.kind!=='search'" class="directory-actions">
        <legend>当前目录</legend>
        <Placeholder :lines="2"/>
      </fieldset>
      <fieldset v-else-if="s.directory" class="directory-actions" :inert="busy">
        <legend>当前目录</legend>
        <DirectoryBreadcrumb :path="[...s.ancestors, s.directory]" :space-kind="space?.kind"
                             aria-label="目录路径"
                             @open="s.go({kind:'directory', space:$event.space_id, node:$event.id})"/>
        <div class="directory-buttons">
          <ElButton @click="upload(s.directory)">上传到当前目录</ElButton>
          <ElButton v-if="canShare(s.directory)" @click="sharing=s.directory">分享</ElButton>
          <ElButton v-if="s.directory.parent_id" @click="copy(s.directory)">复制当前目录</ElButton>
          <template v-if="space&&canEdit(s.directory,space,s.api.user)">
            <ElButton @click="edit(s.directory)">重命名当前目录</ElButton>
            <ElButton @click="edit(s.directory,true)">移动当前目录</ElButton>
            <ElButton @click="remove(s.directory)">将当前目录移入回收站</ElButton>
          </template>
          <ElButton @click="mkdir()">新建目录</ElButton>
        </div>
      </fieldset>
      <p v-else-if="s.route.kind==='search'">搜索结果：{{ s.route.query }}</p>
      <DataTable :options="fileOptions" :loading="loading" :refreshing="busy">
        <template #name="{row}">
          <FileName :disabled="row.kind==='file' && !capabilities.preview" :name="row.name" @open="openFile(row)"/>
        </template>
      </DataTable>
      <PreviewDialog v-if="preview" :capabilities="capabilities" :initial="preview" :blocked="blocked" @close="preview=undefined"
                     @unauthorized="store.api.client.onUnauthenticated()"/>
    </template>
    <CreateDialog v-if="sharing" :api="shareApi" :node="sharing" @close="sharing=undefined"/>
    <UploadDialog v-if="uploadTarget" :drive="s.api" :store="transfers" :fixed="uploadTarget"
                  @close="uploadTarget=null"/>
    <DriveOperationDialog v-if="operation" :operation="operation" :drive="s.api" @close="operation=null"/>
  </div>
</template>

<style scoped>
.directory-actions {
  min-width: 0;
  margin: 0 0 10px;
}

.directory-buttons {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}

.directory-buttons .el-button + .el-button {
  margin-left: 0;
}
</style>
