<script setup lang="ts">
import {notify} from '../components/notifications.ts';
import {computed, ref} from 'vue';
import {ElIcon, ElMenu, ElMenuItem, ElInput, ElProgress, ElSelect} from 'element-plus';
import {Folder, Search, Upload, User} from '@element-plus/icons-vue';
import ElOption from '../components/SelectOption.ts';
import type {Quota} from '../drive/protocol.ts';
import {validateSearch} from '../drive/protocol.ts';
import {formatBytes, quotaPercent} from '../components/quantity.ts';
import 'element-plus/es/components/icon/style/css';
import 'element-plus/es/components/menu/style/css';
import 'element-plus/es/components/menu-item/style/css';
import {adminSection, driveSection, navigate} from '../router.ts';
import 'element-plus/es/components/select/style/css';
import 'element-plus/es/components/option/style/css';

const props = defineProps<{ authenticated: boolean; blocked: boolean; route: string; quota: Quota | null }>();
const emit = defineEmits<{ search: [kind: 'private' | 'public', query: string] }>();
const query = ref('');
const kind = ref<'private' | 'public'>('private');
const sections = [
    {route: 'private/files', label: '文件管理', icon: Folder},
    {route: 'transfers', label: '上传管理', icon: Upload},
    {route: 'account', label: '个人中心', icon: User},
] as const;
const active = computed(() => {
    if (driveSection(props.route) || props.route === 'shares') return 'private/files';
    if (adminSection(props.route) || ['account', 'password', 'sessions', 'security', 'capacity'].includes(props.route)) return 'account';
    return props.route === 'upload' ? 'transfers' : props.route;
});

function select(index: string) {
    const section = sections.find(item => item.route === index);
    if (section) navigate(section.route);
}

function search() {
    if (props.blocked)
        return;
    try {
        validateSearch(query.value);
        emit('search', kind.value, query.value);
    } catch {
        notify('搜索词须为 1–128 个 UTF-8 字节，不含控制字符。', 'error');
    }
}

function searchKey(event: Event) {
    if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        search();
    }
}
</script>
<template>
  <header class="topbar">
    <h1 id="app-title">
      <a class="brand" href="https://github.com/Juruoer/ANOF" target="_blank" rel="noopener noreferrer">ANOF</a>
    </h1>
    <form v-if="authenticated" class="global-search" @submit.prevent="search">
      <ElInput v-model="query" aria-label="按名称搜索所选空间" placeholder="按名称搜索"
               :prefix-icon="Search"
               @keydown="searchKey">
        <template #prepend>
          <ElSelect v-model="kind" aria-label="搜索范围" style="width: 115px">
            <ElOption value="private" label="个人空间"/>
            <ElOption value="public" label="公共空间"/>
          </ElSelect>
        </template>
      </ElInput>
    </form>
    <p v-else class="brand-caption">文件有序，生活从容</p>
    <div v-if="authenticated" class="topbar-end">
      <div class="header-quota">
        <template v-if="quota">
          <div class="quota-heading">
            <span>{{ formatBytes(quota.used.bytes) }} / {{ formatBytes(quota.limit.bytes) }}</span>
            <a href="#/capacity">详情</a>
          </div>
          <ElProgress :percentage="quotaPercent(quota.used.bytes, quota.limit.bytes)" :show-text="false"
                      aria-label="个人空间已用比例"/>
        </template>
        <a v-else href="#/capacity">容量详情</a>
      </div>
      <nav aria-label="应用导航">
        <ElMenu mode="horizontal" :ellipsis="false" :default-active="active" @select="select">
          <ElMenuItem v-for="item in sections" :key="item.route" :index="item.route"
                      :aria-current="active===item.route ? 'page' : undefined">
            <ElIcon>
              <component :is="item.icon"/>
            </ElIcon>
            {{ item.label }}
          </ElMenuItem>
        </ElMenu>
      </nav>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  grid-column: 1/-1;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 1fr) minmax(max-content, 1fr);
  gap: 20px;
  align-items: center;
  padding: 0 28px;
  background: var(--anof-light-surface-color);
  border-bottom: 1px solid var(--anof-light-line-color);
}

.topbar h1 {
  font-size: 26px;
  letter-spacing: 2px;
  margin: 0;
}

.brand {
  font-weight: 750;
  color: var(--anof-light-palette-11-color);
}

.global-search {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 0;
  justify-self: center;
  max-width: none;
  width: 100%;
}

.global-search :deep(.el-input) {
  min-width: 150px;
}

.header-quota {
  font-size: 12px;
  display: grid;
  gap: 8px;
  min-width: 135px;
  flex: 1;
  max-width: 190px;
}

.header-quota .el-progress {
  width: 100%;
}

.anonymous-shell .topbar {
  grid-template-columns: 132px 1fr;
}

.brand-caption {
  font-size: 14px;
  color: var(--anof-light-palette-25-color);
  margin: 0;
}

.topbar-end {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 20px;
}

.quota-heading {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

.global-search :deep(.el-input-group__prepend) {
  background: var(--surface);
}

.global-search :deep(.el-select__wrapper) {
  box-shadow: none;
  background: transparent;
}

.el-menu {
  background-color: transparent;
}

.el-menu--horizontal.el-menu {
  border-bottom: none;
  height: 39px;
}
</style>
