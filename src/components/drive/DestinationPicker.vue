<script setup lang="ts">
import Placeholder from '../../components/skeleton/Placeholder.vue';
import {onMounted} from 'vue';
import {ElButton} from 'element-plus';
import {useDestinationPicker} from '../../drive/picker.ts';
import type {DriveApi} from '../../drive/api.ts';
import type {Node, Space} from '../../drive/protocol.ts';
import DirectoryBreadcrumb from './DirectoryBreadcrumb.vue';

const props = defineProps<{ api: DriveApi; spaces: Space[]; initial?: string | undefined }>();
const emit = defineEmits<{ select: [node: Node | null] }>();
const {
    state,
    open,
    showSpaces,
    refresh
} = useDestinationPicker(props.api, () => props.spaces, node => emit('select', node));
defineExpose({refresh});
onMounted(() => { if (props.initial) void open(props.initial); });

function spaceKind(id: string) {
    return props.spaces.find(space => space.id === id)?.kind;
}
</script>
<template>
  <fieldset :aria-busy="state.kind==='loading'">
    <legend>选择目标目录</legend>
    <div v-if="state.kind==='spaces'" class="dialog-actions">
      <ElButton v-for="space in spaces" :key="space.id" @click="open(space.root_node_id)">
        {{ space.kind === 'private' ? '目标：个人空间' : '目标：公共空间' }}
      </ElButton>
    </div>
    <Placeholder v-else-if="state.kind==='loading'" :lines="4"/>
    <template v-else-if="state.kind==='error'">
      <ElButton @click="showSpaces()">重新选择目标空间</ElButton>
    </template>
    <template v-else>
      <DirectoryBreadcrumb :path="state.ancestors" :space-kind="spaceKind(state.parent.space_id)"
                           aria-label="当前目标路径" @open="open( $event.id)"/>
      <div class="destination-heading">
        <span>进入子目录：</span>
        <ElButton text @click="showSpaces()">返回目标空间选择</ElButton>
      </div>
      <ul class="destination-list">
        <li v-for="node in state.children" :key="node.id">
          <ElButton text :title="node.name" @click="open(node.id)">{{ node.name }}</ElButton>
        </li>
        <li v-if="!state.children.length">本页没有子目录。</li>
      </ul>
      <ElButton v-if="state.cursor" @click="open(state.parent.id)">目标列表首页</ElButton>
      <ElButton v-if="state.next" @click="open(state.parent.id,state.next)">目标列表下一页</ElButton>
    </template>
  </fieldset>
</template>
<style scoped>
.destination-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 12px;
}

.destination-list {
  border: 1px solid var(--anof-light-line-color);
  min-height: 70px;
  max-height: 240px;
  overflow: auto;
  list-style: none;
  padding: 8px;
  margin: 12px 0;
}

.destination-list li {
  padding: 4px 0;
  min-width: 0;
}

.destination-list button {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
