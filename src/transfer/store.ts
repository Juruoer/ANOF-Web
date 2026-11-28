import {ApiError, describeFailure, RECONCILE} from '../api/errors.ts';
import {currentUser} from '../auth/protocol.ts';
import {validateName} from '../drive/protocol.ts';
import {bindUpload, BLOCK, bound, FILE_LIMIT, matchHead, now, offsetNumber, terminal} from './protocol.ts';
import type {RecordValue, Upload} from './protocol.ts';
import type {TransferApi} from './api.ts';
import type {RecordStore} from './records.ts';
import type {HashFile} from './hash.ts';
import type {LockRunner} from './locks.ts';

export interface Progress {
    client_upload_id?: string;
    terminal?: boolean;
    upload_id?: string;
    name: string;
    size: string;
    confirmed: string;
    hashed: number;
    state: string;
}

export interface Job {
    record?: RecordValue;
    verified?: boolean;
    paused?: boolean;
    progress: Progress;
    file: File;
    space_id: string;
    parent_id: string;
    name: string;
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
        clearTimeout(timer);
        reject(Error('已停止等待。'));
    };
    const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
    }, ms);
    signal.addEventListener('abort', abort, {once: true});
});

export class TransferStore {
    queue: Job[] = [];
    progress: Progress[] = [];
    revision = 0;
    #work: Promise<void> = Promise.resolve();
    #scheduling = true;
    #needsSchedule = false;
    #command = false;
    #batch = false;
    #lifetime = new AbortController();
    #controlPending = false;
    #channel: BroadcastChannel | null = null;
    #notifyTimer: ReturnType<typeof setTimeout> | undefined;
    #owners = new Map<string, () => void>();

    #ownerName(key: string): string {
        return `anof-file|${this.api.binding.instance_id}|${this.api.binding.user_id}|${key}`;
    }

    async foreignOwners(keys: string[]): Promise<Set<string>> {
        if (!globalThis.navigator?.locks?.query) return new Set();
        const locks = await navigator.locks.query();
        const held = new Set(locks.held?.map(lock => lock.name));
        return new Set(keys.filter(key => !this.#owners.has(key) && held.has(this.#ownerName(key))));
    }

    async #own(key: string): Promise<void> {
        if (this.#owners.has(key) || typeof window === 'undefined') return;
        await new Promise<void>((resolve, reject) => {
            void navigator.locks.request(this.#ownerName(key), {ifAvailable: true}, async lock => {
                if (!lock || this.#dead) throw Error('另一标签页正在处理此记录。');
                await new Promise<void>(release => {
                    this.#owners.set(key, release);
                    resolve();
                });
            }).catch(reject);
        });
    }

    #release(key: string): void {
        this.#owners.get(key)?.();
        this.#owners.delete(key);
        this.#files.delete(key);
    }

    async observeTerminal(u: Upload): Promise<void> {
        if (!terminal(u.state)) return;
        const r = (await this.records.list(this.api.binding)).find(r => r.client_upload_id === u.client_upload_id);
        if (!r || this.#dead) return;
        await this.lock(r, async () => {
            bindUpload(u, r);
            await this.#save(r, u);
            this.revision++;
            this.#emit();
        });
    }

    requestFileFor: Upload | null = null;

    async continueFromPanel(item: Progress): Promise<void> {
        if (!item.upload_id) throw Error('缺少服务器上传编号。');
        const u = await this.api.get(item.upload_id, this.#lifetime.signal);
        if (this.#dead) return;
        const job = this.queue.find(j => j.progress === item);
        if (u.state === 'EXPIRED' || u.state === 'FAILED' || (!job && !this.#files.has(u.client_upload_id))) {
            this.requestFileFor = u;
            window.location.hash = '/transfers';
            this.#emit();
            return;
        }
        if (job) await this.continueJob(job);
        else await this.continueItem(item);
    }

    #show(item: Progress): void {
        if (!item.upload_id || this.progress.includes(item)) return;
        const active = this.progress.filter(p => !p.terminal);
        const room = Math.max(0, 31 - active.length);
        const recent = room ? this.progress.filter(p => p.terminal).slice(-room) : [];
        this.progress = [...recent, ...active, item];
    }

    #files = new Map<string, File>();
    #active: Progress | null = null;
    busy = false;
    notice = '';
    phase = '等待操作';
    hashed = 0;
    confirmed = '0';
    current: Upload | null = null;
    #controller = new AbortController();
    #dead = false;
    #outcomes = new Set<(name: string, kind: 'success' | 'error' | 'warning') => void>();

    onOutcome(fn: (name: string, kind: 'success' | 'error' | 'warning') => void): () => void {
        this.#outcomes.add(fn);
        return () => {
            this.#outcomes.delete(fn);
        };
    }

    #outcome(name: string, kind: 'success' | 'error' | 'warning'): void {
        if (!this.#dead)
            for (const fn of this.#outcomes)
                fn(name, kind);
    }

    #listeners = new Set<() => void>();
    readonly api: TransferApi;
    readonly records: RecordStore;
    readonly hash: HashFile;
    readonly lock: LockRunner;

    constructor(api: TransferApi, records: RecordStore, hash: HashFile, lock: LockRunner) {
        this.api = api;
        this.records = records;
        this.hash = hash;
        this.lock = lock;
        if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
            this.#channel = new BroadcastChannel(`anof-uploads|${api.binding.instance_id}|${api.binding.user_id}`);
            this.#channel.onmessage = () => {
                if (!this.#dead) {
                    this.revision++;
                    this.#emit();
                }
            };
        }
    }

    subscribe(fn: () => void): () => void {
        this.#listeners.add(fn);
        return () => this.#listeners.delete(fn);
    }

    #emit(): void {
        if (this.#active) {
            this.#active.hashed = this.hashed;
            this.#active.confirmed = this.confirmed;
            this.#active.state = this.current?.state === 'COMPLETED' ? '上传完成' : this.current?.state === 'CANCELLED' ? '已取消' : this.current?.state === 'EXPIRED' ? '上传失败' : this.current?.state === 'FAILED' ? '上传失败' : this.busy && !this.#controller.signal.aborted ? (this.current ? '正在上传' : '正在准备') : '已暂停';
            this.#active.terminal = !!this.current && terminal(this.current.state);
            if (this.current)
                this.#active.upload_id = this.current.id;
        }
        if (!this.#dead)
            for (const fn of this.#listeners)
                fn();
    }

    enqueue(files: File[], target: {
        space_id: string;
        id: string;
    }): void {
        if (this.#dead || files.length + this.#fileCount() > 16 || !files.length)
            throw Error('待传与暂停文件合计最多 16 个。');
        const jobs = files.map(file => {
            if (!Number.isSafeInteger(file.size) || BigInt(file.size) > FILE_LIMIT)
                throw Error('单文件上限为 1 TiB。');
            return {
                progress: {name: file.name, size: String(file.size), confirmed: '0', hashed: 0, state: '正在准备'},
                file,
                space_id: target.space_id,
                parent_id: target.id,
                name: validateName(file.name)
            };
        });
        this.queue.push(...jobs);
        this.#needsSchedule = this.busy;
        this.#scheduling = true;
        this.#emit();
    }

    #notify(): void {
        if (this.#notifyTimer !== undefined || this.#dead)
            return;
        this.#notifyTimer = setTimeout(() => {
            this.#notifyTimer = undefined;
            if (!this.#dead) {
                this.#channel?.postMessage('changed');
            }
        }, 500);
    }

    #fileCount(): number {
        return this.#files.size + this.queue.filter(j => !j.progress.client_upload_id || !this.#files.has(j.progress.client_upload_id)).length;
    }

    retained(r: RecordValue): boolean {
        return this.#files.has(r.client_upload_id);
    }

    continueRetained(r: RecordValue): Promise<void> {
        const file = this.#files.get(r.client_upload_id);
        if (!file)
            throw Error('请重新选择原文件。');
        return this.resume(r, file);
    }

    async prioritize(job: Job): Promise<void> {
        if (!this.queue.includes(job) || job.paused || !job.record)
            throw Error('优先上传需要当前页的等待任务。');
        // 先验证目标任务；失败不会中断当前文件。
        if (this.#controlPending)
            throw new ApiError('busy');
        this.#controlPending = true;
        try {
            const controller = this.#lifetime;
            const digest = await this.hash(job.file, controller.signal, () => {
            });
            if (this.#dead || !this.queue.includes(job) || digest !== job.record.sha256)
                throw Error('原文件验证失败。');
            const u = await this.api.get(job.record.upload_id!, controller.signal);
            bindUpload(u, job.record);
            matchHead(u, await this.api.head(u.id, controller.signal));
            if (!['OPEN', 'CREATING'].includes(u.state))
                throw Error(`${job.name}：优先上传需要等待状态，实际为 ${u.state}。`);
            this.#command = true;
            try {
                const active = this.queue.find(j => j.progress === this.#active);
                this.#controller.abort();
                await this.#work;
                if (active && !active.progress.terminal) {
                    active.paused = false;
                    active.verified = false;
                    active.progress.state = '等待上传';
                }
                job.paused = false;
                job.verified = true;
                this.queue = [job, ...this.queue.filter(j => j !== job)];
            } finally {
                this.#command = false;
                this.#emit();
            }
            void this.start();
        } finally {
            this.#controlPending = false;
        }
    }

    pauseJob(job: Job): void {
        job.paused = true;
        job.verified = false;
        job.progress.state = '已暂停';
        if (job.progress === this.#active) {
            this.#needsSchedule = true;
            this.#controller.abort();
        }
        this.#emit();
    }

    async continueJob(job: Job): Promise<void> {
        if (!job.record) {
            if (job.progress.client_upload_id)
                throw Error('尚未确认服务器接纳，请核对本地记录。');
            job.paused = false;
            this.#scheduling = true;
            void this.start();
            return;
        }
        if (!job.paused)
            throw Error('继续上传需要已暂停的任务。');
        if (this.#controlPending)
            throw new ApiError('busy');
        this.#controlPending = true;
        try {
            const digest = await this.hash(job.file, this.#lifetime.signal, () => {
            });
            if (this.#dead || !this.queue.includes(job) || digest !== job.record.sha256)
                throw Error('原文件验证失败。');
            const u = await this.api.get(job.record.upload_id!, this.#lifetime.signal);
            bindUpload(u, job.record);
            matchHead(u, await this.api.head(u.id, this.#lifetime.signal));
            if (!['OPEN', 'CREATING'].includes(u.state))
                throw Error(`${job.name}：继续上传需要可续传状态，实际为 ${u.state}。`);
            job.paused = false;
            job.verified = true;
            job.progress.state = '等待上传';
            this.#scheduling = true;
            this.#emit();
            void this.start();
        } finally {
            this.#controlPending = false;
        }
    }

    async cancelItem(item: Progress): Promise<void> {
        if (!item.upload_id) {
            if (item.client_upload_id)
                throw Error('创建结果尚未确认，请先核对服务器。');
            const job = this.queue.find(j => j.progress === item);
            if (!job)
                throw Error('任务不在当前页面管理。');
            job.paused = true;
            if (this.isActive(item)) {
                this.#controller.abort();
                await this.#work;
            }
            if (item.client_upload_id)
                throw Error('已存在创建责任，请先核对服务器。');
            this.removePending(job);
            void this.start();
            return;
        }
        const owned = this.queue.find(j => j.progress === item);
        if (owned) {
            owned.paused = true;
            owned.verified = false;
        }
        if (this.#command)
            throw new ApiError('busy');
        this.#command = true;
        try {
            if (this.isActive(item)) {
                this.#controller.abort();
                await this.#work;
            } else if (this.busy) {
                this.#controller.abort();
                const active = this.queue.find(j => j.progress === this.#active);
                await this.#work;
                if (active && !active.paused) {
                    active.verified = false;
                    active.progress.state = '等待上传';
                }
            }
            await this.hideServer(item.upload_id, true);
            if (this.notice !== '历史记录已隐藏。')
                throw Error(this.notice || '取消未确认。');
            this.queue = this.queue.filter(j => j.progress !== item);
            this.#files.delete(item.client_upload_id!);
            item.terminal = true;
            item.state = '已取消';
            this.dismiss(item);
        } finally {
            this.#command = false;
            this.#emit();
            void this.start();
        }
    }

    async batchPage(items: Progress[], action: 'start' | 'pause' | 'cancel'): Promise<{
        name: string;
        message: string;
    }[]> {
        if (items.length > 100)
            throw Error('批量操作最多 100 项。');
        this.#batch = true;
        this.#scheduling = false;
        const results: {
            name: string;
            message: string;
        }[] = [];
        try {
            if (action !== 'start') {
                for (const item of items) {
                    const job = this.queue.find(j => j.progress === item);
                    if (job)
                        this.pauseJob(job);
                }
                await this.#work;
            }
            for (const item of items) {
                if (this.#dead)
                    break;
                const job = this.queue.find(j => j.progress === item);
                try {
                    if (action === 'pause') {
                        if (!job)
                            throw Error('跳过：任务不在当前页面管理。');
                    } else if (action === 'start') {
                        if (!job?.paused)
                            throw Error('跳过：任务不是当前页已暂停任务。');
                        await this.continueJob(job);
                        this.#scheduling = false;
                    } else
                        await this.cancelItem(item);
                    results.push({name: item.name, message: '操作已确认。'});
                } catch (e) {
                    results.push({name: item.name, message: e instanceof Error ? e.message : describeFailure(e)});
                }
            }
        } finally {
            this.#batch = false;
            this.#scheduling = true;
            this.#emit();
            if (action === 'start')
                void this.start();
        }
        return results;
    }

    removePending(job: Job): void {
        if (job.progress === this.#active && this.busy)
            throw Error('请先暂停当前任务。');
        this.queue = this.queue.filter(j => j !== job);
        this.progress = this.progress.filter(p => p !== job.progress);
        this.#emit();
    }

    dismiss(item: Progress): void {
        if (!item.terminal)
            throw Error('请先确认取消任务。');
        this.progress = this.progress.filter(p => p !== item);
        this.#emit();
    }

    async continueItem(item: Progress): Promise<void> {
        const r = (await this.records.list(this.api.binding)).find(r => r.client_upload_id === item.client_upload_id);
        if (!r)
            throw Error('请在上传管理中核对记录。');
        await this.continueRetained(r);
    }

    hideServer(uploadId: string, cancelFirst = false): Promise<void> {
        return this.#run(async (signal) => {
            let u = await this.api.get(uploadId, signal);
            await this.lock({...this.api.binding, client_upload_id: u.client_upload_id}, async () => {
                if (cancelFirst && (await this.foreignOwners([u.client_upload_id])).has(u.client_upload_id))
                    throw Error('无法操作，上传项目位于其他页面。');
                if (cancelFirst && u.state !== 'CANCELLED') {
                    if (terminal(u.state)) {
                        const r = (await this.records.list(this.api.binding)).find(r => r.client_upload_id === u.client_upload_id);
                        if (r)
                            await this.#save(r, u);
                        throw Error(`任务已结束（${u.state}），未执行取消和隐藏。`);
                    }
                    try {
                        await this.api.cancel(uploadId, signal);
                    } catch (error) {
                        u = await this.api.get(uploadId, signal);
                        if (u.state !== 'CANCELLED')
                            throw error;
                    }
                    u = await this.api.get(uploadId, signal);
                    if (u.state !== 'CANCELLED')
                        throw Error('取消未确认，保留历史记录。');
                }
                if (!terminal(u.state))
                    throw Error('只有已结束的任务可以隐藏。');
                const record = (await this.records.list(this.api.binding)).find(r => r.client_upload_id === u.client_upload_id);
                if (record)
                    await this.#save(record, u);
                const item = this.progress.find(p => p.upload_id === u.id);
                if (item) {
                    item.terminal = true;
                    item.state = u.state === 'CANCELLED' ? '已取消' : u.state === 'COMPLETED' ? '上传完成' : '上传失败';
                }
                this.queue = this.queue.filter(j => j.progress !== item);
                try {
                    await this.api.hide(uploadId, signal);
                } catch (error) {
                    const checked = await this.api.get(uploadId, signal);
                    if (!checked.history_hidden_at)
                        throw error;
                }
                this.notice = '历史记录已隐藏。';
                this.#notify();
            });
        });
    }

    isActive(item: Progress): boolean {
        return this.#active === item;
    }

    get pending(): boolean {
        return this.busy || this.queue.length > 0 || this.#files.size > 0;
    }

    clearQueue(): void {
        if (this.busy)
            return;
        const removed = new Set(this.queue.map(j => j.progress));
        this.queue = [];
        this.progress = this.progress.filter(p => !removed.has(p));
        this.#emit();
    }

    pause(): void {
        this.#scheduling = false;
        this.queue = this.queue.filter(job => job.record || job.progress === this.#active);
        for (const job of this.queue) {
            job.paused = true;
            job.verified = false;
            job.progress.state = '已暂停';
        }
        this.#controller.abort();
        this.notice = '';
        this.#emit();
    }

    destroy(): void {
        this.#dead = true;
        this.#lifetime.abort();
        clearTimeout(this.#notifyTimer);
        this.#channel?.close();
        this.#controller.abort();
        this.queue = [];
        this.progress = [];
        this.#active = null;
        for (const key of this.#owners.keys()) this.#release(key);
        this.#files.clear();
        this.current = null;
        this.#listeners.clear();
        this.#outcomes.clear();
    }

    async #identity(signal: AbortSignal): Promise<void> {
        const u = await this.api.client.request('/api/v1/users/me', {status: 200, signal, decode: currentUser});
        if (!u.enabled || u.id !== this.api.binding.user_id || u.instance_id !== this.api.binding.instance_id)
            throw Error('身份已改变，已停止传输。');
    }

    async #save(r: RecordValue, u?: Upload): Promise<RecordValue> {
        // 本地时间不与服务器事件时间比较；重复核对沿用首次终态观察时间。
        const saved = u && terminal(u.state)
            ? (await this.records.list(this.api.binding)).find(value => value.client_upload_id === r.client_upload_id)
            : undefined;
        const localTime = now();
        const updated = saved && terminal(saved.state) ? saved.updated_at
            : terminal(r.state) ? r.updated_at : localTime < r.updated_at ? r.updated_at : localTime;
        const next: RecordValue = {
            ...r, ...(u ? {
                upload_id: u.id,
                parent_id: u.parent_id,
                name: u.name,
                confirmed_offset: u.offset,
                state: u.state
            } : {}), updated_at: updated
        };
        await this.records.put(next);
        if (u)
            this.#notify();
        if (u && this.#active && saved?.state !== u.state && r.state !== u.state) {
            if (u.state === 'COMPLETED')
                this.#outcome(u.name, 'success');
            else if (u.state === 'FAILED' || u.state === 'EXPIRED')
                this.#outcome(u.name, 'error');
        }
        const job = this.queue.find(j => j.progress.client_upload_id === next.client_upload_id);
        if (job && next.upload_id)
            job.record = next;
        if (terminal(next.state)) {
            this.#release(next.client_upload_id);
            this.queue = this.queue.filter(j => j !== job);
        }
        if (u) {
            const p = this.progress.find(p => p.client_upload_id === next.client_upload_id);
            if (p) {
                p.upload_id = u.id;
                p.confirmed = u.offset;
                p.terminal = terminal(u.state);
                if (p.terminal)
                    p.state = u.state === 'COMPLETED' ? '上传完成' : u.state === 'CANCELLED' ? '已取消' : '上传失败';
            }
        }
        return next;
    }

    async #read(r: RecordValue, signal: AbortSignal): Promise<Upload> {
        if (!bound(r, this.api.binding))
            throw Error('恢复记录不属于当前身份。');
        let u: Upload;
        if (r.upload_id)
            u = await this.api.get(r.upload_id, signal);
        else {
            const p = await this.api.list(undefined, signal, r.client_upload_id);
            if (p.items.length !== 1)
                throw Error('未找到创建结果；不会自动重发或生成替代上传。请核对服务器列表。');
            u = p.items[0]!;
        }
        bindUpload(u, r);
        matchHead(u, await this.api.head(u.id, signal));
        this.current = u;
        this.confirmed = u.offset;
        this.#emit();
        return u;
    }

    #run(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
        if (this.busy || this.#dead)
            return Promise.reject(new ApiError('busy'));
        this.#work = this.#execute(action);
        return this.#work;
    }

    async #execute(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
        if (this.busy || this.#dead)
            throw new ApiError('busy');
        this.busy = true;
        this.notice = '';
        this.#controller = new AbortController();
        const signal = this.#controller.signal;
        this.#emit();
        try {
            await this.#identity(signal);
            signal.throwIfAborted();
            await action(signal);
        } catch (error) {
            if (!signal.aborted)
                this.notice = error instanceof ApiError ? describeFailure(error) : error instanceof Error ? error.message : '传输失败，请核对。';
            if (!signal.aborted && this.#active && !this.#active.terminal)
                this.#outcome(this.#active.name, 'warning');
        } finally {
            this.revision++;
            this.busy = false;
            this.#emit();
            this.#active = null;
        }
    }

    async start(): Promise<void> {
        if (this.busy || this.#dead || this.#command || this.#batch || !this.#scheduling || !this.queue.some(j => !j.paused))
            return;
        this.#work = this.#run(async (signal) => {
            await this.#prepare(signal);
            while (this.queue.some(j => j.record && !j.paused)) {
                signal.throwIfAborted();
                const job = this.queue.find(j => j.record && !j.paused)!;
                this.#active = job.progress;
                this.current = null;
                this.confirmed = '0';
                this.hashed = 0;
                try {
                    await this.lock(job.record!, async () => {
                        if (!job.verified) {
                            const sha = await this.hash(job.file, signal, n => {
                                this.hashed = n;
                                this.#emit();
                            });
                            if (sha !== job.record!.sha256)
                                throw Error('原文件验证失败。');
                        }
                        const u = await this.#read(job.record!, signal);
                        job.record = await this.#save(job.record!, u);
                        await this.#continue(job.record!, u, job.file, signal);
                    });
                } catch (e) {
                    job.verified = false;
                    if (signal.aborted)
                        throw e;
                    await this.#reconcileFailure(job.record!, signal);
                    this.notice = e instanceof ApiError ? describeFailure(e) : e instanceof Error ? e.message : describeFailure(e);
                    this.#outcome(job.name, 'warning');
                }
                if (job.progress.terminal) {
                    this.queue = this.queue.filter(j => j !== job);
                } else {
                    job.paused = true;
                    job.verified = false;
                    job.progress.state = '已暂停';
                }
                this.#active = null;
                this.#emit();
                await this.#prepare(signal);
            }
        });
        await this.#work;
        const schedule = this.#needsSchedule;
        this.#needsSchedule = false;
        if (schedule && this.#scheduling && !this.#command && !this.#dead && this.queue.some(j => !j.paused))
            void this.start();
    }

    async #prepare(signal: AbortSignal): Promise<void> {
        const previous = {active: this.#active, current: this.current, confirmed: this.confirmed, hashed: this.hashed};
        try {
            // 每个文件完整摘要、持久创建责任和服务器接纳均先于负载调度。
            for (const job of [...this.queue].filter(j => !j.record && !j.paused)) {
                signal.throwIfAborted();
                // 已接纳的任务占用服务端活动槽；其余选择保留在本页，待腾出名额再首次创建。
                if (this.progress.filter(p => !p.terminal).length >= 8) break;
                this.#active = job.progress;
                this.current = null;
                this.confirmed = '0';
                this.hashed = 0;
                const key = {...this.api.binding, client_upload_id: crypto.randomUUID()};
                try {
                    await this.lock(key, async () => {
                        const sha256 = await this.hash(job.file, signal, n => {
                            this.hashed = n;
                            this.#emit();
                        });
                        signal.throwIfAborted();
                        const time = now();
                        let r: RecordValue = {
                            ...key,
                            record_version: 1,
                            upload_id: null,
                            space_id: job.space_id,
                            parent_id: job.parent_id,
                            name: job.name,
                            size: String(job.file.size),
                            sha256,
                            confirmed_offset: '0',
                            state: 'INITIAL',
                            created_at: time,
                            updated_at: time
                        };
                        await this.#own(key.client_upload_id);
                        await this.#save(r);
                        signal.throwIfAborted();
                        job.progress.client_upload_id = r.client_upload_id;
                        this.#files.set(r.client_upload_id, job.file);
                        r = await this.#save({...r, state: 'UNCERTAIN'});
                        signal.throwIfAborted();
                        try {
                            const u = await this.api.create(r, signal);
                            job.record = await this.#save(r, u);
                            job.verified = true;
                            job.progress.upload_id = u.id;
                            job.progress.state = '等待上传';
                            this.#show(job.progress);
                            this.revision++;
                            this.#active = null;
                            this.#emit();
                        } catch (e) {
                            if (e instanceof ApiError && e.kind === 'rejected') {
                                await this.records.remove(r);
                            } else {
                                await this.#reconcileFailure(r, signal);
                                if (job.record?.upload_id) {
                                    job.progress.upload_id = job.record.upload_id;
                                    this.#show(job.progress);
                                }
                            }
                            throw e;
                        }
                    });
                } catch (e) {
                    job.paused = true;
                    job.progress.state = '已暂停';
                    if (!job.record) {
                        this.queue = this.queue.filter(j => j !== job);
                        this.#release(key.client_upload_id);
                    }
                    if (signal.aborted) throw e;
                    this.notice = e instanceof ApiError ? describeFailure(e) : e instanceof Error ? e.message : describeFailure(e);
                    this.#outcome(`${job.name}（${this.notice}）`, 'warning');
                }
            }
        } finally {
            if (!this.#dead) {
                this.#active = previous.active;
                this.current = previous.current;
                this.confirmed = previous.confirmed;
                this.hashed = previous.hashed;
                this.#emit();
            }
        }
    }

    async resume(r: RecordValue, file: File): Promise<void> {
        if (this.busy)
            throw Error('请等待当前操作结束后继续恢复。');
        this.#scheduling = true;
        await this.#run(signal => this.lock(r, async () => {
            this.current = null;
            this.confirmed = '0';
            this.hashed = 0;
            this.#active = this.progress.find(p => p.client_upload_id === r.client_upload_id) ?? {
                client_upload_id: r.client_upload_id,
                name: r.name,
                size: r.size,
                confirmed: '0',
                hashed: 0,
                state: '等待核对'
            };

            if (!this.#files.has(r.client_upload_id) && this.#fileCount() >= 16)
                throw Error('本页保留文件已达上限。');
            if (!bound(r, this.api.binding))
                throw Error('恢复记录不属于当前身份。');
            if (String(file.size) !== r.size)
                throw Error('重新选择的文件长度不同，拒绝恢复。');
            this.phase = '正在重新计算完整 SHA-256';
            this.hashed = 0;
            this.#emit();
            const sha = await this.hash(file, signal, n => {
                this.hashed = n;
                this.#emit();
            });
            if (sha !== r.sha256)
                throw Error('重新选择的文件摘要不同，拒绝恢复。');
            signal.throwIfAborted();
            try {
                const u = await this.#read(r, signal);
                if (!terminal(u.state)) {
                    await this.#own(r.client_upload_id);
                    this.#files.set(r.client_upload_id, file);
                }
                this.#active.upload_id = u.id;
                this.#show(this.#active);
                const saved = await this.#save(r, u);
                await this.#continue(saved, u, file, signal);
            } catch (error) {
                await this.#reconcileFailure(r, signal);
                throw error;
            }
        }));
    }

    async #continue(r: RecordValue, initial: Upload, file: File, signal: AbortSignal): Promise<void> {
        let u = initial;
        this.current = u;
        this.confirmed = u.offset;
        this.#emit();
        if (u.state === 'OPEN') {
            while (BigInt(u.offset) < BigInt(u.length)) {
                signal.throwIfAborted();
                if (this.queue.some(j => !j.record && !j.paused))
                    await this.#prepare(signal);
                signal.throwIfAborted();
                const start = offsetNumber(u.offset);
                const end = Math.min(start + BLOCK, start + u.max_patch_bytes, file.size);
                r = await this.#save({...r, state: 'UNCERTAIN'});
                signal.throwIfAborted();
                this.phase = '正在发送分块（以服务器确认偏移为准）';
                this.#emit();
                const offset = await this.api.patch(u, file.slice(start, end), signal);
                u = {...u, offset};
                this.current = u;
                this.confirmed = offset;
                this.#emit();
                r = await this.#save(r, u);
            }
            signal.throwIfAborted();
            r = await this.#save({...r, state: 'UNCERTAIN'});
            signal.throwIfAborted();
            u = await this.api.complete(u, signal);
            r = await this.#save(r, u);
        }
        const creating = u.state === 'CREATING';
        await this.#poll(r, u, signal);
        const checked = this.current as Upload | null;
        if (creating && checked?.state === 'OPEN') {
            const saved = await this.#save(r, checked);
            await this.#continue(saved, checked, file, signal);
        }
    }

    async #poll(r: RecordValue, initial: Upload, signal: AbortSignal): Promise<void> {
        let u = initial;
        const deadline = performance.now() + 60000;
        for (let attempt = 0; (['CREATING', 'VERIFYING', 'COMMITTING'].includes(u.state) || (u.state === 'READY' && u.last_error === null)) && attempt < 20 && performance.now() < deadline; attempt++) {
            this.phase = '服务器已接纳，尚未确认上传';
            this.current = u;
            this.#emit();
            await wait(500, signal);
            const remaining = Math.max(1, Math.floor(deadline - performance.now()));
            u = await this.api.get(u.id, AbortSignal.any([signal, AbortSignal.timeout(remaining)]));
            bindUpload(u, r);
            r = await this.#save(r, u);
        }
        this.current = u;
        this.confirmed = u.offset;
        if (u.state === 'READY' && u.last_error)
            this.#outcome(u.name, 'error');
        this.phase = u.state === 'COMPLETED' ? (u.result_deleted_at ? '历史结果已删除，不会重新上传' : '上传已确认') : u.state === 'READY' && u.last_error !== null ? '等待用户选择目标并明确再次完成' : terminal(u.state) ? `上传已终止：${u.state}` : '仍待服务器处理，请稍后明确检查';
        this.#emit();
    }

    async #reconcileFailure(r: RecordValue, signal: AbortSignal): Promise<void> {
        if (signal.aborted || this.#dead)
            return;
        try {
            const u = await this.#read(r, signal);
            await this.#save(r, u);
        } catch { /* 核对失败不改变原始未知结果，也不重新写服务器。 */
        }
        this.notice = RECONCILE;
        this.#emit();
    }

    inspect(r: RecordValue): Promise<void> {
        return this.#run(signal => this.lock(r, async () => {
            const u = await this.#read(r, signal);
            await this.#save(r, u);
            this.phase = u.result_deleted_at ? '历史结果已删除，不会重新上传' : `服务器状态：${u.state}`;
        }));
    }

    cancel(r: RecordValue): Promise<void> {
        return this.#run(signal => this.lock(r, async () => {
            const u = await this.#read(r, signal);
            if (terminal(u.state)) {
                await this.#save(r, u);
                this.notice = '上传已终止，无需再次取消。';
                return;
            }
            await this.#save({...r, upload_id: u.id, state: 'UNCERTAIN'});
            signal.throwIfAborted();
            try {
                await this.api.cancel(u.id, signal);
                this.notice = '服务器已确认逻辑取消；物理清理可能尚未完成。';
                const next = await this.#read({...r, upload_id: u.id}, signal);
                await this.#save(r, next);
            } catch (error) {
                await this.#reconcileFailure(r, signal);
                throw error;
            }
        }));
    }

    retarget(r: RecordValue, target: {
        space_id: string;
        id: string;
    }, name: string): Promise<void> {
        return this.#run(signal => this.lock(r, async () => {
            if (target.space_id !== r.space_id)
                throw Error('完成目标必须位于原空间。');
            const u = await this.#read(r, signal);
            if (!['OPEN', 'READY'].includes(u.state) || u.offset !== u.length)
                throw Error('当前状态不可更改完成目标。');
            validateName(name);
            await this.#save({...r, state: 'UNCERTAIN'});
            signal.throwIfAborted();
            try {
                const next = await this.api.complete(u, signal, {parent_id: target.id, name});
                const saved = await this.#save(r, next);
                await this.#poll(saved, next, signal);
            } catch (error) {
                await this.#reconcileFailure(r, signal);
                throw error;
            }
        }));
    }

    inspectServer(uploadId: string): Promise<void> {
        return this.#run(async (signal) => {
            const u = await this.api.get(uploadId, signal);
            matchHead(u, await this.api.head(uploadId, signal));
            this.current = u;
            this.confirmed = u.offset;
            this.phase = `服务器状态：${u.state}`;
        });
    }

    cancelServer(uploadId: string): Promise<void> {
        return this.#run(async (signal) => {
            const u = await this.api.get(uploadId, signal);
            await this.lock({...this.api.binding, client_upload_id: u.client_upload_id}, async () => {
                try {
                    await this.api.cancel(uploadId, signal);
                    this.notice = '服务器已确认逻辑取消；物理清理可能尚未完成。';
                } catch (error) {
                    if (!signal.aborted) {
                        try {
                            this.current = await this.api.get(uploadId, signal);
                        } catch {
                        }
                    }
                    throw error;
                }
                this.current = await this.api.get(uploadId, signal);
                this.#notify();
                this.phase = `服务器状态：${this.current.state}`;
                const item = this.progress.find(item => item.upload_id === uploadId);
                if (item) {
                    item.state = this.current.state === 'CANCELLED' ? '已取消' : this.current.state === 'COMPLETED' ? '上传完成' : '已暂停';
                    item.terminal = terminal(this.current.state);
                    item.confirmed = this.current.offset;
                }
                if (terminal(this.current.state))
                    this.#release(u.client_upload_id);
            });
        });
    }

    forget(r: RecordValue): Promise<void> {
        return this.#run(() => this.lock(r, async () => {
            if ((await this.foreignOwners([r.client_upload_id])).has(r.client_upload_id))
                throw Error('无法操作，上传项目位于其他页面。');
            await this.records.remove(r);
            this.#release(r.client_upload_id);
            this.queue = this.queue.filter(j => j.progress.client_upload_id !== r.client_upload_id);
            this.progress = this.progress.filter(p => p.client_upload_id !== r.client_upload_id);
        }));
    }
}
