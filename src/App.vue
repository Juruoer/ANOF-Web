<script setup lang="ts">
import {ElButton} from 'element-plus';
import {notify} from './components/notifications.ts';
import {onMounted, proxyRefs, ref, shallowRef, watch} from 'vue';
import Topbar from './layout/Topbar.vue';
import Sidebar from './layout/Sidebar.vue';
import {readSharedEntry} from './share/access.ts';
import Placeholder from './components/skeleton/Placeholder.vue';
import SharedView from './share/views/SharedView.vue';
import Workspace from './layout/Workspace.vue';
import TransferPanel from './transfer/components/TransferPanel.vue';
import Dialog from './components/Dialog.vue';
import {useAppSession} from './composables/useAppSession.ts';
import {describeFailure} from './api/errors.ts';
import {navigate} from './router.ts';

const initial = readSharedEntry();
const app = location.protocol === 'https:' ? proxyRefs(useAppSession(initial)) : null;
const workspace = ref<InstanceType<typeof Workspace>>();
const refreshing = ref(false);
const logoutVisible = ref(false);
onMounted(() => {
    if (!app) notify('请通过配置的同源 HTTPS 入口访问 ANOF。', 'error', true);
});
const pendingSearch = shallowRef<{ kind: 'private' | 'public'; query: string } | null>(null);

watch([() => app?.state.epoch, () => app?.guest], () => {
    pendingSearch.value = null;
    logoutVisible.value = false;
}, {flush: 'sync'});

async function refreshGuestIdentity() {
    await app?.identity.refreshAutomatically();
}

function search(kind: 'private' | 'public', query: string) {
    if (!app || app.blocked) return;
    pendingSearch.value = {kind, query};
    navigate(`${kind}/files`);
}

async function refreshPage() {
    if (!app || app.blocked || refreshing.value) return;
    const epoch = app.state.epoch;
    refreshing.value = true;
    try {
        await workspace.value?.refresh();
    } catch (error) {
        if (app.state.epoch === epoch) notify(describeFailure(error), 'error');
    } finally {
        refreshing.value = false;
    }
}

async function logout() {
    logoutVisible.value = false;
    if (!app) return;
    try {
        await app.identity.logout();
    } catch (error) {
        notify(describeFailure(error), 'error');
    }
}
</script>

<template>
  <h1 v-if="!app" id="app-title">ANOF</h1>
  <main v-else-if="app.serverFailure">
    <p role="alert">{{ app.serverFailure }}</p>
    <ElButton @click="app.checkServer()">重新查询</ElButton>
  </main>
  <Placeholder v-else-if="!app.capabilities" :lines="3"/>
  <template v-else-if="app.guest">
    <main v-if="!app.capabilities.sharing" role="alert">此服务器未启用分享。</main>
    <Placeholder v-else-if="app.state.phase==='checking' || app.checkingGuest" :lines="3"/>
    <SharedView v-else :capabilities="app.capabilities" :entry="app.guest" :epoch="app.state.epoch"
                :display-name="app.blocked ? undefined : app.state.user?.display_name"
                :drive="app.drive" :blocked="app.blocked" :refresh-identity="refreshGuestIdentity"
                @unauthorized="app.state.user && app.identity.invalidate('会话已失效，请重新登录。')"
                @quota="app.quota=$event"/>
  </template>
  <template v-else>
    <div class="desktop-shell"
         :class="[{ 'anonymous-shell': app.state.phase!=='authenticated' }, 'route-' + (app.route ?? 'unknown')]">
      <Topbar :key="app.state.epoch" :authenticated="app.state.phase==='authenticated'"
              :route="app.route ?? 'unknown'"
              :blocked="app.blocked" :quota="app.quota" @search="search"/>
      <Sidebar :capabilities="app.capabilities" :key="app.state.epoch + '|' + app.route" :authenticated="app.state.phase==='authenticated'"
               :route="app.route ?? 'unknown'"
               :refresh-disabled="workspace?.refreshDisabled ?? true" :refreshing="refreshing"
               @refresh="refreshPage"
               :administrator="app.state.user?.role==='administrator'" :blocked="app.blocked"
               @root="workspace?.openRoot()" @logout="logoutVisible=true"/>
      <Workspace ref="workspace" :app="app" :search="pendingSearch"
                 @searched="pendingSearch=null" @logout="logoutVisible=true"/>
      <Dialog v-model="logoutVisible" title="退出登录" confirm-label="确认退出登录" @confirm="logout">
        <p>退出会停止本地上传并清除本页保留的文件。服务器已接纳的任务和浏览器下载可能继续。</p>
      </Dialog>
    </div>
    <TransferPanel :key="app.state.epoch" :store="app.upload" :drive="app.drive" :gated="app.blocked"/>
  </template>
</template>

<style scoped>
.desktop-shell {
  height: auto;
  min-height: 100dvh;
  display: grid;
  grid-template-columns: 188px minmax(0, 1fr);
  grid-template-rows: 76px 1fr;
  overflow: visible;
}
</style>
