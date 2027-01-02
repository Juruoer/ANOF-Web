<script setup lang="ts">
import {driveSection, adminSection} from '../router.ts';
import {computed, onMounted, onBeforeUnmount, ref, watchEffect, type ShallowUnwrapRef} from 'vue';
import type {useAppSession} from '../composables/useAppSession.ts';
import type {Route} from '../router.ts';
import LoginView from '../auth/views/LoginView.vue';
import RegisterView from '../auth/views/RegisterView.vue';
import SharesView from '../share/views/SharesView.vue';
import FilesView from '../drive/views/FilesView.vue';
import TrashView from '../drive/views/TrashView.vue';
import ProfileView from '../setting/views/ProfileView.vue';
import SecurityView from '../setting/views/SecurityView.vue';
import AuditView from '../setting/views/admin/AuditView.vue';
import SessionsView from '../setting/views/SessionsView.vue';
import PasswordView from '../setting/views/PasswordView.vue';
import CapacityView from '../setting/views/CapacityView.vue';
import UsersView from '../setting/views/admin/UsersView.vue';
import InvitesView from '../setting/views/admin/InvitesView.vue';
import ResourcesView from '../setting/views/admin/ResourcesView.vue';
import UploadHistoryView from '../transfer/views/UploadHistoryView.vue';
import UploadView from '../transfer/views/UploadView.vue';
import {useDrivePages} from '../drive/page.ts';
import AdminView from '../setting/views/AdminView.vue';

const props = defineProps<{
    app: ShallowUnwrapRef<ReturnType<typeof useAppSession>>;
    search: { kind: 'private' | 'public'; query: string } | null;
}>();
const emit = defineEmits<{ logout: []; searched: [] }>();
const section = computed(() => adminSection(props.app.page?.route ?? null));
const drive = computed(() => driveSection(props.app.page?.route ?? null));
const pageTitles = {
    login: '登录',
    register: '注册',
    'private/files': '个人空间',
    'public/files': '公共空间',
    'private/trash': '个人回收站',
    'public/trash': '公共回收站',
    shares: '我的分享',
    transfers: '上传历史',
    upload: '上传文件',
    account: '账户资料',
    password: '修改密码',
    sessions: '登录管理',
    security: '安全记录',
    'admin/audit': '管理记录',
    capacity: '容量使用',
    'admin/users': '用户管理',
    'admin/invites': '邀请管理',
    'admin/resources': '资源管理',
} as const satisfies Record<Route, string>;
const route = computed(() => props.app.page?.route ?? null);
const files = useDrivePages(() => props.app.drive, () => drive.value);

function openRoot() {
    if (!props.app.blocked && drive.value) void files.value?.openSpace(drive.value.kind, drive.value.trash);
}

const currentView = ref<{ busy?: boolean; refresh: () => Promise<void> | void }>();
const refreshDisabled = computed(() => Boolean(files.value?.busy.value || currentView.value?.busy ||
    (!files.value && !currentView.value && props.app.page?.route !== 'password')));

async function refresh() {
    if (props.app.blocked || refreshDisabled.value) return;
    if (files.value) await files.value.refresh();
    else if (currentView.value) await currentView.value.refresh();
    else if (props.app.page?.route === 'password')
        await props.app.identity.refreshProfile();
}

defineExpose({openRoot, refresh, refreshDisabled});
watchEffect(() => {
    if (props.search && files.value && props.app.route === `${props.search.kind}/files` && !props.app.blocked) {
        void files.value.openSpace(props.search.kind, false, props.search.query);
        emit('searched');
    }
}, {flush: 'post'});

const content = ref<HTMLElement>();
const guards = new AbortController();
onMounted(() => {
    for (const type of ['click', 'auxclick', 'contextmenu', 'submit', 'keydown'])
        content.value!.addEventListener(type, guard, {capture: true, signal: guards.signal});
});
onBeforeUnmount(() => guards.abort());

function guard(event: Event) {
    if (!props.app.blocked) return;
    if (event.type === 'submit' || (event instanceof KeyboardEvent ? event.key === 'Enter' :
        event.target instanceof Element && event.target.closest('button,a'))) {
        event.preventDefault();
        event.stopImmediatePropagation();
    }
}
</script>

<template>
  <div class="workspace">
    <div class="identity-feedback">
      <button v-if="app.state.verification==='failed'||app.state.logoutUnconfirmed"
              :disabled="app.state.busy||app.identity.checking" @click="app.identity.refresh()">重新核对身份
      </button>
    </div>
    <button v-if="app.state.phase!=='authenticated'&&app.state.logoutUnconfirmed"
            @click="emit('logout')">再次发起登出
    </button>
    <main ref="content" class="workspace-content" :aria-busy="app.blocked">
      <section v-if="app.capabilities && route && (!section || app.admin)"
               :key="app.state.epoch + '|' + (drive ? 'drive' : app.page?.route)" aria-labelledby="page-title">
        <h2 id="page-title">{{ pageTitles[route] }}</h2>
        <div v-if="(route==='login' || route==='register') && !app.capabilities.cookie_login" role="alert">
          此服务器未启用浏览器登录。
        </div>
        <div v-else-if="route==='shares' && !app.capabilities.sharing" role="alert">此服务器未启用分享。</div>
        <LoginView v-else-if="route==='login'" :store="app.identity"/>
        <RegisterView v-else-if="route==='register'" :store="app.identity"/>
        <FilesView v-else-if="(route==='private/files' || route==='public/files') && files && app.upload"
                   :capabilities="app.capabilities" :context="files" :transfers="app.upload" :blocked="app.blocked"
                   :verification-failed="app.state.verification==='failed'"/>
        <TrashView v-else-if="(route==='private/trash' || route==='public/trash') && files" :context="files"/>
        <SharesView v-else-if="route==='shares' && app.drive" ref="currentView"
                    :client="app.drive.client" :blocked="app.blocked"/>
        <UploadHistoryView v-else-if="route==='transfers' && app.drive && app.upload" ref="currentView"
                           :capabilities="app.capabilities" :drive="app.drive" :store="app.upload" :blocked="app.blocked"
                           :verification-failed="app.state.verification==='failed'"/>
        <UploadView v-else-if="route==='upload' && app.drive && app.upload" ref="currentView"
                    :drive="app.drive" :store="app.upload"/>
        <ProfileView ref="currentView" v-else-if="route==='account'" :store="app.identity"/>
        <PasswordView v-else-if="route==='password'" :store="app.identity"/>
        <div v-else-if="route==='sessions' && !app.capabilities.session_management" role="alert">此服务器未启用登录管理。</div>
        <SessionsView v-else-if="route==='sessions'" ref="currentView" :client="app.identity.api"
                      :blocked="app.blocked" @logout="emit('logout')"/>
        <CapacityView v-else-if="route==='capacity' && app.drive" ref="currentView"
                      :api="app.drive" @quota="app.quota=$event"/>
        <div v-else-if="route==='security' && !app.capabilities.security_events" role="alert">此服务器未启用安全记录。</div>
        <SecurityView v-else-if="route==='security'" ref="currentView" :client="app.identity.api" :blocked="app.blocked"/>
        <div v-else-if="section==='audit' && !app.capabilities.admin_audit_events" role="alert">此服务器未启用管理记录。</div>
        <AuditView v-else-if="section==='audit' && app.admin" ref="currentView" :api="app.admin" :blocked="app.blocked"/>
        <AdminView v-else-if="section && section!=='audit' && app.admin" ref="currentView" :section="section" :api="app.admin">
          <template #users="bindings">
            <UsersView v-bind="bindings" :security-enabled="app.capabilities.security_events" :blocked="app.blocked"/>
          </template>
          <template #invites="bindings">
            <InvitesView v-bind="bindings"/>
          </template>
          <template #resources="bindings">
            <ResourcesView v-bind="bindings" :statistics-enabled="app.capabilities.storage_statistics"
                           :sharing-enabled="app.capabilities.sharing" :blocked="app.blocked"/>
          </template>
        </AdminView>
      </section>
      <template v-else-if="app.page">
        <a v-if="app.state.phase==='authenticated'" href="#/private/files">返回文件管理</a>
        <a v-else href="#/login">前往登录</a>
      </template>
    </main>
  </div>
</template>

<style scoped>
.workspace {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: visible;
}

.identity-feedback {
  padding: 0 26px;
  background: var(--anof-light-surface-color);
}

.identity-feedback button {
  margin: 8px 0;
}

.workspace-content {
  flex: 1;
  min-width: 0;
  padding: var(--workspace-padding);
}

.anonymous-shell .workspace {
  grid-column: 1/-1;
}

.anonymous-shell .workspace-content {
  display: grid;
  place-items: center;
}

.anonymous-shell .workspace-content > section {
  width: min(480px, 100%);
  padding: 32px 38px;
}
</style>
