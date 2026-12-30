<script setup lang="ts">
import {computed, shallowRef, watch} from 'vue';
import {ElButton} from 'element-plus';
import DataTable from '../../components/DataTable.vue';
import {dateText, type TableOptions} from '../../components/table.ts';
import OperationDialog, {type Operation} from '../../components/OperationDialog.vue';
import {ShareApi, type Change} from '../api.ts';
import type {ApiClient} from '../../api/client.ts';
import {states, type Share} from '../protocol.ts';
import {useShares} from '../store.ts';
import LinkDialog from '../components/LinkDialog.vue';
import DetailDialog from '../components/DetailDialog.vue';

const props = defineProps<{client: ApiClient; blocked: boolean}>();
const api = new ShareApi(props.client);
const {rows, pagination, busy, loading, failed, refresh, first, change} = useShares(api);
defineExpose({busy, refresh});
const operation = shallowRef<Operation>();
const detail = shallowRef<Share>(), reveal = shallowRef<Share>();
watch(() => props.blocked, blocked => {
    if (blocked) detail.value = reveal.value = operation.value = undefined;
});

function confirm(items: Share[], action: Change, batch = false) {
    const title = action === 'delete' ? '删除记录' : '撤销分享';
    const target = batch ? '所选 ' + items.length + ' 项' : '“' + items[0]!.name + '”';
    operation.value = {
        title, label: title,
        message: action === 'delete' ? '删除' + target + '的分享记录？链接将立即失效，记录无法恢复，源文件会保留。'
            : '撤销' + target + '的分享？链接将失效，保留分享记录。',
        action: () => change(items, action, batch)
    };
}

const options = computed<TableOptions<Share>>(() => ({
    label: '我的分享', emptyText: '暂无分享记录。', rows: rows.value, pagination: pagination.value,
    columns: [
        {key: 'name', label: '创建时名称', value: r => r.name},
        {key: 'state', label: '状态', width: 116, value: r => states[r.state]},
        {key: 'password', label: '密码保护', width: 96, value: r => r.password_protected ? '是' : '否'},
        {key: 'created', label: '创建时间', width: 170, value: r => dateText(r.created_at)},
        {key: 'expires', label: '到期时间', width: 170, value: r => dateText(r.expires_at)},
        {key: 'access', label: '访问次数', width: 98, value: r => r.access_count},
        {key: 'downloads', label: '下载次数', width: 98, value: r => r.download_count}
    ],
    actions: row => [
        ...(row.link_available ? [{label: '查看链接', run: () => { reveal.value = row; }}] : []),
        {label: '分享详情', run: () => { detail.value = row; }},
        ...(row.state === 'active' ? [{label: '撤销分享', run: () => confirm([row], 'revoke')}] : []),
        {label: '删除记录', run: () => confirm([row], 'delete')}
    ],
    bulk: [
        {label: '撤销所选', run: items => confirm(items, 'revoke', true)},
        {label: '删除所选', run: items => confirm(items, 'delete', true)}
    ]
}));
</script>

<template>
  <ElButton v-if="failed" @click="first">重新读取首页</ElButton>
  <template v-else>
    <DataTable :options="options" :loading="loading && !rows.length" :refreshing="busy || blocked"/>
    <small>访问和下载次数仅供参考。修改密码或续期请创建新分享，再撤销原链接。</small>
  </template>
  <LinkDialog v-if="reveal" :row="reveal" :api="api" @close="reveal=undefined"/>
  <DetailDialog v-if="detail" :row="detail" :api="api" @close="detail=undefined"/>
  <OperationDialog v-if="operation" :operation="operation" @close="operation=undefined"/>
</template>
