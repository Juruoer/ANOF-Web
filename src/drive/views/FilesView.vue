<script setup lang="ts">
import UploadDialog from '../../components/upload/UploadDialog.vue';
import type {TransferStore} from '../../transfer/store.ts';
import {ElButton} from 'element-plus';
import DirectoryBreadcrumb from '../../components/drive/DirectoryBreadcrumb.vue';
import DriveOperationDialog from '../../components/drive/DriveOperationDialog.vue';
import DataTable from '../../components/DataTable.vue';
import {computed} from 'vue';
import {downloadFile, requestDownload} from '../download.ts';
import {cursorPagination, dateText, type TableOptions, type RowAction} from '../../components/table.ts';
import {formatBytes} from '../../components/quantity.ts';
import {notify} from '../../components/notifications.ts';
import {ApiError} from '../../api/errors.ts';
import {canEdit, type Node} from '../protocol.ts';
import type {DrivePageContext} from '../page.ts';

const {context} = defineProps<{ context: DrivePageContext; transfers: TransferStore }>();
const {s, space, busy, operation, uploadTarget, confirm, upload, showOperation, afterCopy} = context;
const store = s.value;

function edit(node: Node, move = false, copy = false) {
    showOperation({
        title: copy ? '复制文件' : move ? `移动：${node.name}` : `重命名：${node.name}`,
        name: node.name,
        label: move || copy ? '提交到所选目录' : '确认',
        ...(move || copy ? {spaces: copy ? store.spaces : [space.value!]} : {}),
        action: async (name, target) => {
            const origin = location.hash;
            await store.mutate(() => copy ? store.api.copy(node, target!, name) : store.api.update(node, name, target ?? undefined),
                [() => store.api.node(node.id)], copy ? '文件已复制。' : move ? '节点已移动。' : '名称已更新。',
                target ? {kind: 'directory', space: target.space_id, node: target.id} : store.route);
            if (copy) afterCopy(origin);
        },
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
    }] : [{label: '下载', run: () => downloadFile(node.id)}, {label: '复制文件', run: () => edit(node, false, true)}];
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
                    message: `依次移动 ${nodes.length} 项，保留各自名称，各项独立生效。`,
                    spaces: [space.value!],
                    label: '确认批量移动',
                    action: (_, target) => s.value.batch(nodes, node => {
                        if (!canEdit(node, space.value!, s.value.api.user))
                            throw new ApiError('rejected', 403, 'FORBIDDEN');
                        return s.value.api.update(node, node.name, target!);
                    })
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
            run: nodes => confirm('批量移入回收站', `将依次处理 ${nodes.length} 项，各项独立生效。`, '确认批量移入回收站', () => s.value.batch(nodes, node => {
                if (!canEdit(node, space.value!, s.value.api.user))
                    throw new ApiError('rejected', 403, 'FORBIDDEN');
                return s.value.api.remove(node);
            }))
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
    <p v-if="busy">{{ s.writing ? '正在处理，请勿重复提交。' : '正在读取…' }}</p>
    <template v-else-if="!s.error && (s.route.kind==='directory' || s.route.kind==='search')">
      <fieldset v-if="s.directory" class="directory-actions">
        <legend>当前目录</legend>
        <DirectoryBreadcrumb :path="[...s.ancestors, s.directory]" :space-kind="space?.kind"
                             aria-label="目录路径"
                             @open="s.go({kind:'directory', space:$event.space_id, node:$event.id})"/>
        <div class="directory-buttons">
          <ElButton @click="upload(s.directory)">上传到当前目录</ElButton>
          <template v-if="space&&canEdit(s.directory,space,s.api.user)">
            <ElButton @click="edit(s.directory)">重命名当前目录</ElButton>
            <ElButton @click="edit(s.directory,true)">移动当前目录</ElButton>
            <ElButton @click="remove(s.directory)">将当前目录移入回收站</ElButton>
          </template>
          <ElButton @click="mkdir()">新建目录</ElButton>
        </div>
      </fieldset>
      <p v-else>搜索结果：{{ s.route.kind === 'search' ? s.route.query : '' }}</p>
      <DataTable :options="fileOptions"/>
    </template>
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
