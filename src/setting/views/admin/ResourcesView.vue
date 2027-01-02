<script lang="ts" setup>
import {computed, onBeforeUnmount, ref, shallowRef, watch} from 'vue';
import {ElButton, ElTabPane, ElTabs} from 'element-plus';
import 'element-plus/es/components/tabs/style/css';
import 'element-plus/es/components/tab-pane/style/css';
import type {ManagedQuota} from '../../protocol.ts';
import {committedUsage} from '../../protocol.ts';
import type {Overview} from '../../overview.ts';
import {formatBytes} from '../../../components/quantity.ts';
import {rateText} from '../../policies.ts';
import {notify} from '../../../components/notifications.ts';
import {describeFailure} from '../../../api/errors.ts';
import {dateText} from '../../../components/table.ts';
import ResourcesDialog from '../../components/ResourcesDialog.vue';
import LimitsDialog from '../../components/LimitsDialog.vue';
import StorageStatistics from '../../components/StorageStatistics.vue';
import ResourceFacts from '../../components/ResourceFacts.vue';
import type {AdminPageContext} from '../../page.ts';

const props = defineProps<{statisticsEnabled: boolean; sharingEnabled: boolean; context: AdminPageContext; quota: ManagedQuota | null; overview: Overview | null; blocked: boolean}>();
const {s} = props.context;
const tab = ref('0'), editor = ref<'defaults' | 'public' | 'budget' | 'rates'>();
const locked = computed(() => props.blocked || s.value.loading || s.value.writing || !props.overview || !props.quota);
const visible = ref(!document.hidden);
const usage = shallowRef<Overview['runtime']>();
const stale = ref(false);
function visibility() { visible.value = !document.hidden; }
document.addEventListener('visibilitychange', visibility);
onBeforeUnmount(() => document.removeEventListener('visibilitychange', visibility));
watch(() => props.overview, value => {
    usage.value = value?.runtime;
    stale.value = false;
}, {immediate: true});
watch(() => tab.value === '0' && visible.value && !locked.value, (active, _, cleanup) => {
    if (!active) return;
    const controller = new AbortController();
    const {signal} = controller;
    let timer = setTimeout(sample, 10000);
    cleanup(() => {
        clearTimeout(timer);
        controller.abort();
    });
    async function sample() {
        try {
            const result = await s.value.api.runtime(signal);
            if (signal.aborted) return;
            usage.value = result;
            stale.value = false;
        } catch (error) {
            if (signal.aborted) return;
            if (!stale.value) notify(describeFailure(error), 'warning');
            stale.value = true;
        }
        timer = setTimeout(sample, 10000);
    }
}, {immediate: true, flush: 'sync'});

const quotaText = (v: {bytes: string; nodes: string}) => formatBytes(v.bytes) + ' / ' + v.nodes + ' 个节点';
const unlimited = (n: number) => n || '不限';
const days = (n: number) => n + ' 天';
const storage = computed(() => props.overview?.storage);
const transfer = computed(() => props.overview?.transfer);
const sharing = computed(() => props.overview?.sharing);
const budget = computed(() => {
    const v = storage.value;
    return {
        '内容预算': v && formatBytes(v.content_budget_bytes),
        '已计费物理内容（P）': v && formatBytes(v.retained_bytes),
        '预留（R）': v && formatBytes(v.reserved_bytes),
        'P + R': v && formatBytes(committedUsage(v)),
        '待回收（T, P 的子集）': v && `${formatBytes(v.pending_gc_bytes)} / ${v.pending_gc_objects} 个对象`,
        '正在删除（T 的子集）': v && `${formatBytes(v.deleting_bytes)} / ${v.deleting_objects} 个对象`,
        '隔离（P 的子集）': v && `${formatBytes(v.quarantined_bytes)} / ${v.quarantined_objects} 个对象`,
        '不可用（P 的子集）': v && `${formatBytes(v.unavailable_bytes)} / ${v.unavailable_objects} 个对象`,
        '实例节点': v && `已用 ${v.used_nodes} / 预留 ${v.reserved_nodes} / 上限 ${v.node_limit}`,
        '磁盘采样': v && (v.disk_status === 'AVAILABLE' ? `可用 ${formatBytes(v.free_bytes!)}，安全余量 ${formatBytes(v.safety_margin_bytes!)}` : '暂不可用（不是零剩余空间）'),
        '磁盘采样时间': v && dateText(v.sampled_at)
    };
});
</script>

<template>
  <ElTabs @tab-change="tab=String($event)" aria-label="资源管理">
    <ElTabPane label="概况" name="0">
      <ResourceFacts :facts="{
        '注册用户数 / 上限': overview ? overview.registered + ' / ' + overview.userLimit : undefined,
        '有效分享数': overview?.shares,
        '元数据采样时间': overview ? dateText(overview.sampledAt) : undefined
      }"/>
      <h3>当前传输</h3>
      <p>当前下载并发已包含预览请求和匿名访客的请求。</p>
      <ResourceFacts :facts="{
        '当前上传并发': usage?.uploads, '当前下载并发': usage?.downloads,
        '其中匿名下载': usage?.anonymous, '传输采样时间': usage && dateText(usage.sampledAt)
      }"/>
      <small v-if="stale">刷新失败，当前显示上次采样结果。</small>
    </ElTabPane>
    <ElTabPane label="空间管理" name="space" lazy>
      <h3>新用户默认配额</h3>
      <ResourceFacts :facts="{
        '个人空间': overview ? quotaText(overview.defaults.private) : undefined,
        '公共空间贡献': overview ? quotaText(overview.defaults.contribution) : undefined
      }"/>
      <ElButton :disabled="locked" @click="editor='defaults'">修改默认配额</ElButton>
      <h3>公共空间配额</h3>
      <ResourceFacts :facts="{
        '上限': quota ? quotaText(quota.quota.limit) : undefined,
        '已用': quota ? quotaText(quota.quota.used) : undefined,
        '预留': quota ? quotaText(quota.quota.reserved) : undefined
      }"/>
      <ElButton :disabled="locked" @click="editor='public'">修改配额</ElButton>
      <h3>实例存储预算</h3>
      <ResourceFacts :facts="budget"/>
      <ElButton :disabled="locked" @click="editor='budget'">修改内容预算</ElButton>
    </ElTabPane>
    <ElTabPane v-if="statisticsEnabled" label="存储统计" name="statistics" lazy>
      <StorageStatistics v-if="tab==='statistics'" :ref="context.panel" :api="s.api"/>
    </ElTabPane>
    <ElTabPane label="传输管理" name="transfer" lazy>
      <h3>速率与并发</h3>
      <p>下载和预览共用下载并发与速率。登录访客使用账户额度，匿名访客共享匿名下载池，两者都受实例上限约束。</p>
      <ResourceFacts :facts="{
        '实例上传总速率': transfer && rateText(transfer.max_upload_rate_kib_s_total),
        '实例下载总速率': transfer && rateText(transfer.max_download_rate_kib_s_total),
        '用户默认上传速率': overview ? rateText(overview.rates.upload_kib_s) : undefined,
        '用户默认下载速率': overview ? rateText(overview.rates.download_kib_s) : undefined,
        '实例上传并发上限': transfer?.max_concurrent_uploads_total, '实例下载并发上限': transfer?.max_concurrent_downloads_total,
        '用户默认上传并发': transfer?.default_concurrent_uploads, '用户默认下载并发': transfer?.default_concurrent_downloads,
        '匿名下载池并发上限': transfer?.max_concurrent_anonymous_downloads,
        '匿名下载池总速率': transfer && rateText(transfer.max_anonymous_download_rate_kib_s)
      }"/>
      <ElButton :disabled="locked" @click="editor='rates'">修改用户默认速率</ElButton>
      <p>默认速率适用于未单独设置对应方向速率的新老账户。速率为 0 表示不限速，空间字节额度为 0 表示没有可用容量。</p>
      <h3>上传登记与记录</h3>
      <ResourceFacts :facts="{
        '每用户登记上限': transfer?.max_active_uploads_per_user, '实例登记上限': transfer && unlimited(transfer.max_active_uploads_total),
        '每用户记录上限': transfer && unlimited(transfer.max_upload_records_per_user),
        '实例记录上限': transfer && unlimited(transfer.max_upload_records_total),
        '空闲期限': transfer && days(transfer.upload_idle_timeout_days),
        '最长活动期限': transfer && days(transfer.upload_max_lifetime_days),
        '历史保留期': transfer && days(transfer.upload_history_retention_days)
      }"/>
    </ElTabPane>
    <ElTabPane v-if="sharingEnabled" label="分享管理" name="sharing" lazy>
      <ResourceFacts :facts="{
        '默认有效期': sharing && days(sharing.default_expiration_days),
        '最长有效期': sharing && days(sharing.max_expiration_days),
        '每用户有效分享上限': sharing?.max_active_shares_per_user,
        '实例有效分享上限': sharing?.max_active_shares_total,
        '分享历史保留期': sharing && days(sharing.share_history_retention_days),
        '访客会话有效期': sharing && sharing.access_session_lifetime_minutes + ' 分钟'
      }"/>
    </ElTabPane>
  </ElTabs>
  <ResourcesDialog v-if="editor==='rates'" :api="s.api" @close="editor=undefined; s.refresh()"/>
  <LimitsDialog v-else-if="editor && quota" :api="s.api" :kind="editor" :space="quota.space_id"
                @changed="s.refresh()" @close="editor=undefined"/>
</template>

<style scoped>
h3 { margin-top: 20px; }
p, small { color: var(--muted); }
</style>
