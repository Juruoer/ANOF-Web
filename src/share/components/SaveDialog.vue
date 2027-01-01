<script setup lang="ts">
import {onMounted, onScopeDispose, ref, shallowRef} from 'vue';
import Dialog from '../../components/Dialog.vue';
import DestinationPicker from '../../components/drive/DestinationPicker.vue';
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {notify} from '../../components/notifications.ts';
import {describeFailure} from '../../api/errors.ts';
import type {DriveApi} from '../../drive/api.ts';
import type {Node, Quota, Space} from '../../drive/protocol.ts';
import type {SharedNode} from '../access.ts';
import {saveShared} from '../save.ts';

const props = defineProps<{drive: DriveApi; shareId: string; nodes: SharedNode[]; blocked: boolean}>();
const emit = defineEmits<{close: []; saved: [ids: Set<string>]; quota: [quota: Quota]; writing: [busy: boolean]}>();
const visible = ref(true), busy = ref(false);
const space = shallowRef<Space>();
const target = shallowRef<Node | null>(null);
const controller = new AbortController();
const {signal} = controller;
onScopeDispose(() => controller.abort());
onMounted(async () => {
    try {
        const spaces = await props.drive.spaces(signal);
        if (!signal.aborted) space.value = spaces.find(item => item.kind === 'private');
    } catch (error) {
        if (signal.aborted) return;
        notify(describeFailure(error), 'error');
        emit('close');
    }
});

async function submit() {
    const parent = target.value;
    if (busy.value || props.blocked || !parent || parent.space_id !== space.value?.id) return;
    busy.value = true;
    emit('writing', true);
    try {
        const result = await saveShared(props.drive, props.shareId, parent, props.nodes, signal);
        if (signal.aborted) return;
        if (result.quota) emit('quota', result.quota);
        emit('saved', result.saved);
        notify(result.message, result.successful ? 'success' : 'warning');
    } catch (error) {
        if (!signal.aborted) notify(describeFailure(error), 'error');
    } finally {
        if (!signal.aborted) {
            emit('writing', false);
            emit('close');
        }
    }
}
</script>

<template>
  <Dialog v-model="visible" title="保存到我的云盘" :busy="busy" :confirm-disabled="blocked || !target"
          @confirm="submit" @close="emit('close')">
    <span>{{ nodes.length === 1 ? nodes[0]!.name : '已选 ' + nodes.length + ' 项' }}</span>
    <div v-if="space" :inert="busy || blocked">
      <DestinationPicker :api="drive" :spaces="[space]" :initial="space.root_node_id" @select="target=$event"/>
    </div>
    <Placeholder v-else :lines="4"/>
  </Dialog>
</template>
