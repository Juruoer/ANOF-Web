<script setup lang="ts">
import {ref} from 'vue';
import type {ApiClient} from '../../api/client.ts';
import ActivityList from '../components/ActivityList.vue';

defineProps<{client: ApiClient; blocked: boolean}>();
const list = ref<InstanceType<typeof ActivityList>>();
defineExpose({refresh: () => list.value?.refresh(), get busy() { return list.value?.busy; }});
</script>
<template>
  <ActivityList ref="list" :client="client" scope="self" :blocked="blocked"/>
</template>
