<script setup lang="ts">
import {onMounted, onScopeDispose, ref} from 'vue';
import {ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu} from 'element-plus';
import {MoreFilled} from '@element-plus/icons-vue';
import type {PreviewItem} from '../navigation.ts';

const props = defineProps<{item: PreviewItem; pinned?: boolean; fullscreen?: boolean}>();
const dock = ref<HTMLElement>();
const visible = ref(true), menu = ref(false);
const dropdown = ref<InstanceType<typeof ElDropdown>>();
let timer: ReturnType<typeof setTimeout>;
const events = new AbortController();
function reveal() {
    visible.value = true;
    clearTimeout(timer);
    timer = setTimeout(() => { visible.value = !!dock.value?.querySelector(':focus-visible'); }, 3000);
}
onMounted(() => {
    for (const event of ['pointermove', 'pointerdown', 'keydown', 'focusin', 'focusout']) {
        window.addEventListener(event, reveal, {signal: events.signal, passive: true});
    }
    window.addEventListener('keydown', event => {
        if (menu.value && event.key === 'Escape') {
            event.stopPropagation();
            dropdown.value?.handleClose();
        }
    }, {capture: true, signal: events.signal});
    reveal();
});
onScopeDispose(() => {
    events.abort();
    clearTimeout(timer);
});
async function run(action: string) {
    if (action === 'download') props.item.download();
    else {
        if (props.fullscreen && document.fullscreenElement) {
            try {
                await document.exitFullscreen();
            } catch {
                if (document.fullscreenElement) return;
            }
        }
        if (!events.signal.aborted) props.item.action?.run();
    }
}
</script>

<template>
  <div ref="dock" class="dock" :class="{hidden: !visible && !pinned && !menu}" role="group" aria-label="预览工具栏">
    <slot name="above"/>
    <slot/>
    <ElDropdown ref="dropdown" :teleported="false" popper-class="preview-menu" placement="top-end" trigger="click" @visible-change="menu=$event" @command="run">
      <ElButton text :icon="MoreFilled" aria-label="更多操作"/>
      <template #dropdown>
        <ElDropdownMenu>
          <ElDropdownItem command="download">下载</ElDropdownItem>
          <ElDropdownItem v-if="item.action" command="extra">{{ item.action.label }}</ElDropdownItem>
        </ElDropdownMenu>
      </template>
    </ElDropdown>
  </div>
</template>

<style scoped>
.dock {
  --preview-hover: #44526b;
  --preview-pressed: #52617a;
  position: absolute;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  white-space: nowrap;
  background: rgb(21 30 46 / 93%);
  color: white;
  border-radius: 16px;
  box-shadow: 0 8px 28px rgb(0 0 0 / 18%);
  transition: opacity .18s;
}
.hidden:not(:hover) { opacity: 0; pointer-events: none; }
.dock :deep(.el-button.is-text) {
  margin: 0;
  padding: 8px 10px;
  color: white;
  --el-fill-color-light: var(--preview-hover);
  --el-fill-color: var(--preview-pressed);
}
.dock :deep([aria-pressed=true]) { background: #365685; }
.dock :slotted(.readout) {
  width: 6ch;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.dock :deep(.preview-menu.el-popper) {
  --el-bg-color-overlay: #151e2e;
  --el-border-color-light: #44526b;
  --el-text-color-regular: white;
  --el-dropdown-menuItem-hover-fill: var(--preview-hover);
  --el-dropdown-menuItem-hover-color: white;
  border-radius: 12px;
}
.dock :deep(.preview-menu .el-dropdown-menu) { border-radius: 12px; overflow: hidden; }
.dock :deep(.preview-menu .el-dropdown-menu__item:active) { background: var(--preview-pressed); }
.el-dropdown { border-left: 1px solid #738098; padding-left: 6px; }
</style>
