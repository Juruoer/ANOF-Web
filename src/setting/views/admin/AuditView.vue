<script setup lang="ts">
import {ref} from 'vue';
import type {AdminApi} from '../../api.ts';
import type {Column} from '../../../components/table.ts';
import type {Activity} from '../../activity.ts';
import ActivityList from '../../components/ActivityList.vue';

defineProps<{api: AdminApi; blocked: boolean}>();
const columns: Column<Activity>[] = [
    {key: 'actor', label: '操作者', width: 112, value: row => row.operator!.actor},
    {key: 'actorId', label: '操作者 ID', value: row => row.operator!.actorId ?? '—'},
    {key: 'subjectId', label: '目标用户 ID', value: row => row.operator!.subjectId ?? '—'}
];
const list = ref<InstanceType<typeof ActivityList>>();
defineExpose({refresh: () => list.value?.refresh(), get busy() { return list.value?.busy; }});
</script>
<template>
  <ActivityList ref="list" :client="api.client" scope="audit" :blocked="blocked" :extra-columns="columns"/>
</template>
