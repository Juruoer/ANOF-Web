<script setup lang="ts">
import {ElButton, ElDropdown, ElDropdownMenu, ElDropdownItem, ElTooltip} from 'element-plus';
import type {ObjectDirective} from 'vue';
import {protectedAction} from '../auth/protected.ts';
import type {RowAction} from './table.ts';
import 'element-plus/es/components/dropdown/style/css';
import 'element-plus/es/components/dropdown-menu/style/css';
import 'element-plus/es/components/dropdown-item/style/css';

const props = defineProps<{
    actions: RowAction[];
    locked?: boolean;
}>();

function activate(index: number) {
    const action = props.actions[index];
    if (props.locked || !action)
        return;
    protectedAction(() => {
        if (action.disabled)
            return;
        action.run();
    });
}

// Element Plus shares its disabled prop between the main button and the caret.
function setMainDisabled(root: HTMLElement, {value}: { value: boolean }) {
    const main = root.querySelector<HTMLButtonElement>('.el-button-group > button:first-child');
    if (main) main.disabled = value;
}

const vMainDisabled: ObjectDirective<HTMLElement, boolean> = {mounted: setMainDisabled, updated: setMainDisabled};
</script>
<template>
  <div v-if="actions.length" class="row-actions">
    <ElTooltip :disabled="!actions[0]!.disabled || !actions[0]!.reason" :content="actions[0]!.reason ?? ''">
      <span>
        <ElDropdown v-if="actions.length > 1" v-main-disabled="!!locked || !!actions[0]!.disabled" :disabled="!!locked"
                    split-button trigger="click" teleported @click="activate(0)" @command="activate">
          {{ actions[0]!.label }}
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem v-for="(action, index) in actions.slice(1)" :key="index" :command="index + 1"
                              :disabled="locked || !!action.disabled" :title="action.reason">{{ action.label }}</ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <ElButton v-else :disabled="locked || !!actions[0]!.disabled" @click="activate(0)">{{ actions[0]!.label }}</ElButton>
      </span>
    </ElTooltip>
  </div>
</template>
<style scoped>
.row-actions {
  display: flex;
  gap: 0;
  align-items: center;
  flex-wrap: wrap;
}

.row-actions :deep(.el-button) {
  margin: 0;
}

.row-actions :deep(button) {
  font-size: 12px;
  padding: 4px 6px !important;
}
</style>
