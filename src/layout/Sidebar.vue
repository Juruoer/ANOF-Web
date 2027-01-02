<script setup lang="ts">
import {computed, ref, type DefineComponent} from 'vue';
import type {Capabilities} from '../server/protocol.ts';
import {Loading} from '@element-plus/icons-vue';
import {ElIcon, ElDivider, ElMenu, ElMenuItem, ElSubMenu, type MenuInstance} from 'element-plus';
import {adminSection, driveSection, navigate} from '../router.ts';
import 'element-plus/es/components/menu/style/css';
import 'element-plus/es/components/menu-item/style/css';
import 'element-plus/es/components/sub-menu/style/css';
import 'element-plus/es/components/divider/style/css';

const props = defineProps<{
    authenticated: boolean;
    capabilities: Capabilities;
    administrator: boolean;
    blocked: boolean;
    refreshing: boolean;
    refreshDisabled: boolean;
    route: string
}>();
const emit = defineEmits<{ root: []; refresh: []; logout: [] }>();
const spaces = [
    {index: 'private/files', label: '个人空间'}, {index: 'public/files', label: '公共空间'},
    {index: 'private/trash', label: '个人回收站'}, {index: 'public/trash', label: '公共回收站'},
    {index: 'shares', label: '我的分享'},
] as const;
const uploads = [{index: 'transfers', label: '上传历史'}, {index: 'upload', label: '上传文件'}] as const;
const account = [{index: 'account', label: '账户资料'}, {index: 'capacity', label: '容量使用'}] as const;
const securityItems = [
    {index: 'password', label: '修改密码'}, {index: 'sessions', label: '登录管理'}, {index: 'security', label: '安全记录'}
] as const;
const adminItems = [
    {index: 'admin/users', label: '用户管理'}, {index: 'admin/invites', label: '邀请管理'},
    {index: 'admin/resources', label: '资源管理'}, {index: 'admin/audit', label: '管理记录'}
] as const;
const items = computed(() => driveSection(props.route) || props.route === 'shares'
    ? spaces.filter(item => item.index !== 'shares' || props.capabilities.sharing) :
    props.route === 'transfers' || props.route === 'upload' ? uploads : account);
const groups = computed(() => {
    if (!adminSection(props.route) && ![...account, ...securityItems].some(item => item.index === props.route)) return [];
    const security = securityItems.filter(item =>
        (item.index !== 'sessions' || props.capabilities.session_management) &&
        (item.index !== 'security' || props.capabilities.security_events));
    const loginGroup = {index: 'security-menu', label: '登录与安全', items: security};
    if (!props.administrator) return [loginGroup];
    const admin = adminItems.filter(item => item.index !== 'admin/audit' || props.capabilities.admin_audit_events);
    return [loginGroup, {index: 'admin-menu', label: '管理员管理', items: admin}];
});
const opened = computed(() => groups.value.filter(group => group.items.some(item => item.index === props.route))
    .map(group => group.index));
const menu = ref<MenuInstance>();
// The library declaration exposes the index prop descriptor instead of its string value.
const SubMenu = ElSubMenu as unknown as DefineComponent<{ index: string }>;

function activateItem(event: KeyboardEvent) {
    const item = event.target;
    if (item instanceof HTMLElement && item.getAttribute('role') === 'menuitem' && !item.hasAttribute('aria-haspopup')) {
        event.preventDefault();
        item.click();
    }
}

function toggleGroup(event: KeyboardEvent, index: string) {
    if ((event.currentTarget as HTMLElement).getAttribute('aria-expanded') === 'true') menu.value?.close(index);
    else menu.value?.open(index);
}

function select(index: string) {
    if (index === 'refresh' || index === 'logout') {
        menu.value?.updateActiveIndex(props.route);
        if (!props.blocked && index === 'logout') emit('logout');
        if (!props.blocked && index === 'refresh' && !props.refreshDisabled && !props.refreshing) emit('refresh');
        return;
    }
    const item = items.value.find(item => item.index === index)
        ?? groups.value.map(group => group.items.find(item => item.index === index)).find(Boolean);
    if (item) {
        if (item.index === props.route && driveSection(props.route)) emit('root');
        else navigate(item.index);
    }
}
</script>

<template>
  <aside v-if="authenticated" class="sidebar" aria-label="页面导航">
    <nav aria-label="主导航" @keydown.enter="activateItem" @keydown.space="activateItem">
      <ElMenu ref="menu" :default-active="route" :default-openeds="opened"
              @select="select">
        <ElMenuItem v-for="item in items" :key="item.index" :index="item.index" tabindex="0"
                    :aria-current="route===item.index ? 'page' : undefined">
          {{ item.label }}
        </ElMenuItem>
        <SubMenu v-for="group in groups" :key="group.index" :index="group.index" tabindex="0"
                 @keydown.enter.self.prevent="toggleGroup($event, group.index)"
                 @keydown.space.self.prevent="toggleGroup($event, group.index)">
          <template #title>{{ group.label }}</template>
          <ElMenuItem v-for="item in group.items" :key="item.index" :index="item.index" tabindex="0"
                      :aria-current="route===item.index ? 'page' : undefined">
            {{ item.label }}
          </ElMenuItem>
        </SubMenu>
        <li role="separator">
          <ElDivider/>
        </li>
        <ElMenuItem index="refresh" :aria-busy="refreshing" :aria-disabled="blocked || refreshing || refreshDisabled"
                    :tabindex="blocked || refreshing || refreshDisabled ? -1 : 0"
                    :disabled="blocked || refreshing || refreshDisabled">
          <ElIcon v-if="refreshing" class="is-loading" aria-hidden="true"><Loading/></ElIcon>刷新页面
        </ElMenuItem>
        <ElMenuItem index="logout" :tabindex="blocked ? -1 : 0" :disabled="blocked">
          退出登录
        </ElMenuItem>
      </ElMenu>
    </nav>
  </aside>
</template>

<style scoped>
.sidebar {
  background: var(--anof-light-palette-13-color);
  border-right: 1px solid var(--anof-light-palette-14-color);
  padding: 24px 14px;
}

.el-menu, .el-menu--vertical.el-menu :deep(.el-menu) {
  background-color: transparent;
}

.el-menu--vertical.el-menu {
  border-right: none;
}

</style>
