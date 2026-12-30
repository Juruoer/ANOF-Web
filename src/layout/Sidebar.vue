<script setup lang="ts">
import {computed, ref, type DefineComponent} from 'vue';
import {Loading} from '@element-plus/icons-vue';
import {ElIcon, ElDivider, ElMenu, ElMenuItem, ElSubMenu, type MenuInstance} from 'element-plus';
import {adminSection, driveSection, navigate} from '../router.ts';
import 'element-plus/es/components/menu/style/css';
import 'element-plus/es/components/menu-item/style/css';
import 'element-plus/es/components/sub-menu/style/css';
import 'element-plus/es/components/divider/style/css';

const props = defineProps<{
    authenticated: boolean;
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
const account = [{index: 'account', label: '账户资料'}, {index: 'password', label: '修改密码'}, {
    index: 'capacity',
    label: '容量使用'
}] as const;
const admin = [{index: 'admin/users', label: '用户管理'}, {
    index: 'admin/invites',
    label: '邀请管理'
}, {index: 'admin/resources', label: '资源管理'}] as const;
const items = computed(() => driveSection(props.route) || props.route === 'shares' ? spaces :
    props.route === 'transfers' || props.route === 'upload' ? uploads : account);
const menu = ref<MenuInstance>();
// The library declaration exposes the index prop descriptor instead of its string value.
const AdminSubMenu = ElSubMenu as unknown as DefineComponent<{ index: string }>;

function activateItem(event: KeyboardEvent) {
    const item = event.target;
    if (item instanceof HTMLElement && item.getAttribute('role') === 'menuitem' && !item.hasAttribute('aria-haspopup')) {
        event.preventDefault();
        item.click();
    }
}

function toggleAdmin(event: KeyboardEvent) {
    if ((event.currentTarget as HTMLElement).getAttribute('aria-expanded') === 'true') menu.value?.close('admin-menu');
    else menu.value?.open('admin-menu');
}

function select(index: string) {
    if (index === 'refresh' || index === 'logout') {
        menu.value?.updateActiveIndex(props.route);
        if (!props.blocked && index === 'logout') emit('logout');
        if (!props.blocked && index === 'refresh' && !props.refreshDisabled && !props.refreshing) emit('refresh');
        return;
    }
    const item = [...items.value, ...(props.administrator ? admin : [])].find(item => item.index === index);
    if (item) {
        if (item.index === props.route && driveSection(props.route)) emit('root');
        else navigate(item.index);
    }
}
</script>

<template>
  <aside v-if="authenticated" class="sidebar" aria-label="页面导航">
    <nav aria-label="主导航" @keydown.enter="activateItem" @keydown.space="activateItem">
      <ElMenu ref="menu" :default-active="route" :default-openeds="adminSection(route) ? ['admin-menu'] : []"
              @select="select">
        <ElMenuItem v-for="item in items" :key="item.index" :index="item.index" tabindex="0"
                    :aria-current="route===item.index ? 'page' : undefined">
          {{ item.label }}
        </ElMenuItem>
        <AdminSubMenu
                v-if="administrator && (adminSection(route) || account.some(item => item.index === route))"
                index="admin-menu" tabindex="0"
                @keydown.enter.self.prevent="toggleAdmin" @keydown.space.self.prevent="toggleAdmin">
          <template #title>管理员管理</template>
          <ElMenuItem v-for="item in admin" :key="item.index" :index="item.index" tabindex="0"
                      :aria-current="route===item.index ? 'page' : undefined">
            {{ item.label }}
          </ElMenuItem>
        </AdminSubMenu>
        <li role="separator">
          <ElDivider/>
        </li>
        <ElMenuItem index="refresh" :aria-busy="refreshing" :tabindex="blocked || refreshing || refreshDisabled ? -1 : 0"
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
