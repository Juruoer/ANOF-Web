import type {Token, MarkedToken} from 'marked';
import type {TokenStream} from 'prismjs';
import {externalLink, language, type FormatRequest, type Part} from './format.ts';

// A dedicated, single-use worker. Only the requested grammars are loaded.
Object.assign(globalThis, {Prism: {disableWorkerMessageHandler: true, manual: true}});
const grammars = {
    clike: () => import('prismjs/components/prism-clike.js'),
    markup: () => import('prismjs/components/prism-markup.js'),
    css: () => import('prismjs/components/prism-css.js'),
    javascript: () => import('prismjs/components/prism-javascript.js'),
    typescript: () => import('prismjs/components/prism-typescript.js'),
    jsx: () => import('prismjs/components/prism-jsx.js'),
    tsx: () => import('prismjs/components/prism-tsx.js'),
    markdown: () => import('prismjs/components/prism-markdown.js'),
    c: () => import('prismjs/components/prism-c.js'),
    cpp: () => import('prismjs/components/prism-cpp.js'),
    java: () => import('prismjs/components/prism-java.js'),
    python: () => import('prismjs/components/prism-python.js'),
    go: () => import('prismjs/components/prism-go.js'),
    rust: () => import('prismjs/components/prism-rust.js'),
    bash: () => import('prismjs/components/prism-bash.js'),
    sql: () => import('prismjs/components/prism-sql.js'),
    json: () => import('prismjs/components/prism-json.js'),
    yaml: () => import('prismjs/components/prism-yaml.js'),
    toml: () => import('prismjs/components/prism-toml.js')
};
type Grammar = keyof typeof grammars;
const needs: Partial<Record<Grammar, Grammar[]>> = {
    c: ['clike'], cpp: ['c'], java: ['clike'], go: ['clike'], javascript: ['clike'], typescript: ['javascript'],
    jsx: ['markup', 'javascript'], tsx: ['jsx', 'typescript'], markdown: ['markup']
};

async function load(key: Grammar): Promise<void> {
    for (const dep of needs[key] ?? []) await load(dep);
    await grammars[key]();
}

let budget = 24000;
function check(depth: number) {
    if (--budget < 0 || depth > 48) throw Error('Format limit');
}

async function highlight(source: string, lang: string): Promise<Part[]> {
    if (!Object.hasOwn(grammars, lang)) return [source];
    // A missing grammar chunk must not prevent rendering the rest of the document.
    try {
        await import('prismjs/components/prism-core.js');
        await load(lang as Grammar);
    } catch {
        return [source];
    }
    const prism = (globalThis as typeof globalThis & {Prism: typeof import('prismjs')}).Prism;
    const grammar = prism.languages[lang];
    if (!grammar) return [source];
    const output: Part[] = [];
    function add(value: TokenStream, depth: number, token?: string) {
        check(depth);
        if (typeof value === 'string') output.push(token ? {tag: 'span', token, children: [value]} : value);
        else if (Array.isArray(value)) for (const item of value) add(item, depth + 1, token);
        else add(value.content, depth + 1, value.type);
    }
    add(prism.tokenize(source, grammar), 0);
    return output;
}

// Build a closed set of elements. Never pass source HTML or arbitrary attributes to the DOM.
async function markdown(tokens: Token[], depth = 0): Promise<Part[]> {
    const output: Part[] = [];
    const children = (items: Token[]) => markdown(items, depth + 1);
    for (const item of tokens) {
        check(depth);
        const token = item as MarkedToken;
        switch (token.type) {
            case 'space': case 'def': break;
            case 'text': output.push(...(token.tokens ? await children(token.tokens) : [token.text])); break;
            case 'escape': output.push(token.text); break;
            case 'checkbox': output.push(token.checked ? '☑ ' : '☐ '); break;
            case 'hr': case 'br': output.push({tag: token.type, children: []}); break;
            case 'strong': case 'em': case 'del': case 'blockquote':
                output.push({tag: token.type, children: await children(token.tokens)}); break;
            case 'heading': output.push({tag: 'h' + token.depth, children: await children(token.tokens)}); break;
            case 'paragraph': output.push({tag: 'p', children: await children(token.tokens)}); break;
            case 'codespan': output.push({tag: 'code', children: [token.text]}); break;
            case 'code': {
                const key = token.lang?.split(/\s/u)[0]?.toLowerCase() ?? '';
                const content = await highlight(token.text, language(key) || key);
                output.push({tag: 'pre', children: [{tag: 'code', children: content}]});
                break;
            }
            case 'list': output.push({tag: token.ordered ? 'ol' : 'ul', children: await children(token.items)}); break;
            case 'list_item': output.push({tag: 'li', children: await children(token.tokens)}); break;
            case 'table': {
                const rows: Part[] = [];
                for (const row of [token.header, ...token.rows]) {
                    const cells: Part[] = [];
                    for (const cell of row) {
                        check(depth);
                        cells.push({tag: cell.header ? 'th' : 'td', children: await children(cell.tokens)});
                    }
                    rows.push({tag: 'tr', children: cells});
                }
                output.push({tag: 'table', children: rows});
                break;
            }
            case 'link': {
                const href = externalLink(token.href);
                if (href) output.push({tag: 'a', href, children: await children(token.tokens)});
                else output.push(token.raw);
                break;
            }
            default: output.push(token.raw);
        }
    }
    return output;
}

self.onmessage = async ({data}: MessageEvent<FormatRequest>) => {
    try {
        const parts = data.render ? await markdown((await import('marked')).marked.lexer(data.source))
            : await highlight(data.source, data.language);
        self.postMessage(parts);
    } catch {
        self.postMessage(null);
    }
};
