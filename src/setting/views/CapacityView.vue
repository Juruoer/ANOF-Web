<script setup lang="ts">
import {notify} from '../../components/notifications.ts';
import {onBeforeUnmount, shallowRef} from 'vue';
import QuotaCard from '../components/QuotaCard.vue';
import type {DriveApi} from '../../drive/api.ts';
import type {Space, Quota} from '../../drive/protocol.ts';
import {describeFailure} from '../../api/errors.ts';

const {api} = defineProps<{
    api: DriveApi;
}>();
const emit = defineEmits<{
    quota: [
        value: Quota
    ];
}>();
const spaces = shallowRef<Space[]>([]);
const controller = new AbortController();
let alive = true, request = 0;

async function read() {
    const current = ++request;
    try {
        const result = await api.spaces(controller.signal);
        if (alive && current === request) {
            spaces.value = result;
            emit('quota', result.find(space => space.kind === 'private')!.quota);
        }
    } catch (error) {
        if (alive && current === request)
            notify(describeFailure(error), 'error');
    }
}

onBeforeUnmount(() => {
    alive = false;
    controller.abort();
});
defineExpose({refresh: read});
void read();
</script>
<template>
  <div>
    <p>已用包含回收站；预留属于尚未完成的上传。</p>
    <div class="quota-grid">
      <template v-for="space in spaces" :key="space.id">
        <QuotaCard :title="space.kind==='private'?'个人空间':'公共空间'" :quota="space.quota"/>
        <QuotaCard v-if="space.my_contribution_quota" title="我的公共贡献"
                   :quota="space.my_contribution_quota"/>
      </template>
    </div>
  </div>
</template>

<style scoped>
.quota-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 20px;
  margin-top: 24px;
}
</style>
