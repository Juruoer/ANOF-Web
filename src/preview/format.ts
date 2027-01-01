const extensions: Record<string, string> = {
    md: 'markdown', markdown: 'markdown', mdown: 'markdown', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', cc: 'cpp',
    cxx: 'cpp', 'c++': 'cpp', java: 'java', py: 'python', python: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
    ts: 'typescript', jsx: 'jsx', tsx: 'tsx', html: 'markup', htm: 'markup', svg: 'markup', xml: 'markup', vue: 'markup',
    css: 'css', go: 'go', rs: 'rust', sh: 'bash', sql: 'sql', json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'toml'
};

export function language(name: string) {
    const extension = name.split('.').at(-1)!.toLowerCase();
    return Object.hasOwn(extensions, extension) ? extensions[extension]! : '';
}

export type Part = string | {tag: string; children: Part[]; token?: string; href?: string};
export type FormatRequest = {source: string; language: string; render: boolean};

export function externalLink(value: string) {
    try {
        const url = new URL(value);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
    } catch {
        // Relative paths must not cause authenticated requests to this site.
    }
    return undefined;
}
