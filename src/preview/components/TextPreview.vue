<script setup lang="ts">
import {computed, h, nextTick, onScopeDispose, ref, shallowRef, type VNodeChild} from 'vue';
import {ElButton, ElInput, ElTooltip} from 'element-plus';
import {ArrowDown, ArrowUp, Close, Minus, Plus, Search} from '@element-plus/icons-vue';
import {notify} from '../../components/notifications.ts';
import {language, type Part} from '../format.ts';
import type {PreviewItem} from '../navigation.ts';
import {useTextSearch} from '../useTextSearch.ts';
import PreviewToolbar from './PreviewToolbar.vue';

const props = defineProps<{item: PreviewItem; text: string; truncated: boolean}>();
const lang = language(props.item.name);
const source = props.text.replace(/\r\n?/gu, '\n');
const numbered = !!lang && source.split('\n', 12001).length <= 12000;
const wrap = ref(true), numbers = ref(numbered), size = ref(16);
const code = shallowRef<Part[]>([source]), documentParts = shallowRef<Part[]>();
const rendered = ref(false), rendering = ref(false);
const view = ref<HTMLElement>(), search = ref(false), input = ref<InstanceType<typeof ElInput>>();
const parts = computed(() => rendered.value ? documentParts.value! : code.value);
const {query, total, position, move} = useTextSearch(view, () => parts.value);
const canSearch = !!CSS.highlights;
let worker: Worker | undefined;
let timer: ReturnType<typeof setTimeout>;

function stop() {
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
    rendering.value = false;
}
onScopeDispose(stop);

function format(render: boolean) {
    stop();
    rendering.value = render;
    function finish(result?: Part[]) {
        stop();
        if (!result) {
            if (render) notify('Markdown 渲染失败，已保留源码。', 'warning');
            return;
        }
        if (render) {
            documentParts.value = result;
            rendered.value = true;
        } else code.value = result;
    }
    try {
        const current = new Worker(new URL('../format.worker.ts', import.meta.url), {type: 'module'});
        worker = current;
        timer = setTimeout(() => finish(), 4000);
        current.onmessage = event => { if (worker === current) finish(event.data); };
        current.onerror = event => {
            event.preventDefault();
            if (worker === current) finish();
        };
        current.postMessage({source, language: lang, render});
    } catch {
        finish();
    }
}
if (lang && numbered) format(false);

function toggleMarkdown() {
    if (props.truncated || rendering.value) return;
    if (documentParts.value) rendered.value = !rendered.value;
    else format(true);
}
async function toggleSearch() {
    search.value = !search.value;
    query.value = '';
    await nextTick();
    if (search.value) input.value?.focus();
}

function node(part: Part): VNodeChild {
    if (typeof part === 'string') return part;
    const attrs = part.href ? {href: part.href, target: '_blank', rel: 'noopener noreferrer'}
        : part.token ? {class: 'syntax-' + part.token} : {};
    return h(part.tag, attrs, part.children.map(node));
}

const lines = computed(() => {
    if (!numbered) return code.value.map(node);
    const result: VNodeChild[][] = [[]];
    for (const piece of code.value) {
        const text = typeof piece === 'string' ? piece : piece.children[0] as string;
        text.split('\n').forEach((fragment, index) => {
            if (index) {
                result.at(-1)!.push('\n');
                result.push([]);
            }
            if (fragment) result.at(-1)!.push(typeof piece === 'string' ? fragment : node({...piece, children: [fragment]}));
        });
    }
    return result.map(line => h('span', {class: 'code-line'}, line));
});
const Content = () => rendered.value ? h('article', documentParts.value!.map(node)) : h('pre', lines.value);
</script>

<template>
  <div class="reader">
    <div v-if="truncated" class="limit">{{ lang === 'markdown' ? '文件较大，仅预览前 2 MiB 源码。' : '文件较大，仅预览前 2 MiB 内容。' }}</div>
    <div ref="view" class="scroll" :class="{wrap, numbers}" :style="{fontSize: size+'px'}" tabindex="0">
      <Content/>
    </div>
    <PreviewToolbar :item="item" :pinned="search">
      <template #above>
        <div v-if="search" class="find">
          <ElInput ref="input" v-model="query" aria-label="查找内容" placeholder="查找内容" :maxlength="256" @keydown.enter.prevent="move(1)"/>
          <span>{{ position }}/{{ total }}</span>
          <ElButton text :icon="ArrowUp" aria-label="上一处" :disabled="!total" @click="move(-1)"/>
          <ElButton text :icon="ArrowDown" aria-label="下一处" :disabled="!total" @click="move(1)"/>
          <ElButton text :icon="Close" aria-label="关闭查找" @click="toggleSearch"/>
        </div>
      </template>
      <ElButton text :icon="Minus" aria-label="减小字号" :disabled="size<=10" @click="size-=2"/>
      <span class="readout">{{ size }}px</span>
      <ElButton text :icon="Plus" aria-label="增大字号" :disabled="size>=40" @click="size+=2"/>
      <ElButton v-if="!rendered" text :aria-pressed="wrap" @click="wrap=!wrap">自动换行</ElButton>
      <ElButton v-if="!rendered && numbered" text :aria-pressed="numbers" @click="numbers=!numbers">行号</ElButton>
      <ElButton v-if="canSearch" text :icon="Search" :aria-pressed="search" @click="toggleSearch">查找</ElButton>
      <ElTooltip v-if="lang==='markdown'" :disabled="!truncated" content="文件大小超过 2 MiB，无法渲染完整的 Markdown 文档。">
        <span><ElButton text :disabled="truncated" :loading="rendering" @click="toggleMarkdown">{{ rendered ? '查看源码' : '渲染' }}</ElButton></span>
      </ElTooltip>
    </PreviewToolbar>
  </div>
</template>

<style scoped>
.reader { height: 100%; display: flex; flex-direction: column; }
.limit { padding: 8px; background: var(--el-color-warning-light-9); text-align: center; }
.scroll { flex: 1; min-height: 0; overflow: auto; padding: 24px 5vw 130px; line-height: 1.65; }
.scroll :deep(pre) { margin: 0; tab-size: 4; font: inherit; font-family: ui-monospace, Consolas, monospace; }
.wrap > :deep(pre) { white-space: pre-wrap; overflow-wrap: anywhere; }
.scroll :deep(.code-line) { display: block; min-height: 1.65em; }
.numbers { counter-reset: line; }
.numbers :deep(.code-line) { counter-increment: line; padding-left: 6ch; position: relative; }
.numbers :deep(.code-line::before) {
  content: counter(line);
  position: absolute;
  left: 0;
  width: 5ch;
  padding-right: 1ch;
  text-align: right;
  color: var(--muted);
  user-select: none;
}
.scroll :deep(article) { max-width: 880px; margin: auto; overflow-wrap: anywhere; }
.scroll :deep(article pre) { background: var(--canvas); padding: 16px; overflow: auto; border-radius: 8px; }
.scroll :deep(article h2) { font-size: 1.5em; }
.scroll :deep(article h3) { font-size: 1.2em; }
.scroll :deep(blockquote) { border-left: 4px solid var(--line); padding-left: 1em; color: var(--muted); }
.scroll :deep(table) { border-collapse: collapse; }
.scroll :deep(:is(td, th)) { padding: 6px 12px; border: 1px solid var(--line); }
.scroll :deep(:is(.syntax-keyword, .syntax-tag, .syntax-bold, .syntax-title)) { color: #7543ad; font-weight: 600; }
.scroll :deep(:is(.syntax-string, .syntax-attr-value, .syntax-url)) { color: #117347; }
.scroll :deep(:is(.syntax-number, .syntax-boolean, .syntax-function, .syntax-class-name)) { color: #155fa6; }
.scroll :deep(:is(.syntax-property, .syntax-operator, .syntax-builtin)) { color: #a3401b; }
.scroll :deep(.syntax-comment) { color: #687687; font-style: italic; }
.find {
  position: absolute;
  bottom: calc(100% + 8px);
  right: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  background: #202b40;
  padding: 10px;
  border-radius: 12px;
}
.find .el-input { width: 200px; }
:global(::highlight(anof-result)) { background: #ffed93; color: #202b40; }
:global(::highlight(anof-current)) { background: #ffac55; color: #202b40; }
</style>
