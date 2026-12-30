import {batchNotice, type BatchResult} from '../api/batchNotice.ts';
import type {UploadOutcome} from './upload-notices.ts';
import {ApiError, describeFailure, RECONCILE} from '../api/errors.ts';
import {currentUser} from '../auth/protocol.ts';
import {validateName} from '../drive/protocol.ts';
import {bindUpload, bound, FILE_LIMIT, matchHead, now, offsetNumber, terminal} from './protocol.ts';
import type {Binding, RecordValue, Upload} from './protocol.ts';
import type {TransferApi} from './api.ts';
import {RecordsFull, type RecordStore} from './records.ts';
import {UploadChunks} from './chunks.ts';
import {checkResume, FileDigests} from './verification.ts';
import type {HashFile} from './hash.ts';
import type {LockRunner} from './locks.ts';

export type Publication = Binding & {upload_id: string; space_id: string; parent_id: string};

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
    chunks: UploadChunks;
    record?: RecordValue;
    paused?: boolean;
    digestKey?: string;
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
    #digests = new FileDigests();
    #scheduling = true;
    #preparing: {job: Job; controller: AbortController} | undefined;
    #running = new Map<Job, {controller: AbortController; done: Promise<void>; patching?: boolean}>();
    #pump?: Promise<void> | undefined;
    #pumpController = new AbortController();
    #wake?: (() => void) | undefined;
    #limit = 1;
    #rateCap = Infinity;
    #retry?: ReturnType<typeof setTimeout> | undefined;
    #blocked = '';
    #delay = 0;
    #policyUntil = 0;
    #refreshPolicy: Promise<void> | undefined;
    #controlBusy = false;
    get busy(): boolean {
        return this.#controlBusy || !!this.#pump || this.#running.size > 0;
    }
    #command = false;
    #batch = false;
    #lifetime = new AbortController();
    #controlPending: AbortController | undefined;
    #checkingPriority: Job | undefined;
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

    #release(key: string, keepDigest = false): void {
        this.#owners.get(key)?.();
        this.#owners.delete(key);
        const file = this.#files.get(key);
        if (file && !keepDigest) this.#digests.forget(file);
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
        const job = this.queue.find(j => j.progress === item);
        if (job) return this.continueJob(job);
        if (item.client_upload_id && this.#files.has(item.client_upload_id)) return this.continueItem(item);
        const u = await checkResume(this.#lifetime.signal, signal => this.api.get(item.upload_id!, signal));
        if (this.#dead) return;
        this.requestFileFor = u;
        window.location.hash = '/transfers';
        this.#emit();
    }

    #show(item: Progress): void {
        if (!item.upload_id || this.progress.includes(item)) return;
        this.progress = [...this.progress, item];
        while (this.progress.length > 32) {
            const oldest = this.progress.findIndex(p => p.terminal);
            if (oldest < 0) break;
            this.progress.splice(oldest, 1);
        }
    }

    #files = new Map<string, File>();

    notice = '';
    phase = '等待操作';
    confirmed = '0';
    current: Upload | null = null;
    #controller = new AbortController();
    #dead = false;
    #outcomes = new Set<(name: string, kind: UploadOutcome) => void>();

    onOutcome(fn: (name: string, kind: UploadOutcome) => void): () => void {
        this.#outcomes.add(fn);
        return () => {
            this.#outcomes.delete(fn);
        };
    }

    #outcome(name: string, kind: UploadOutcome): void {
        if (!this.#dead)
            for (const fn of this.#outcomes)
                fn(name, kind);
    }

    #published = new Set<string>();
    #listeners = new Set<() => void>();
    #publicationListeners = new Set<(event: Publication) => void>();

    onPublished(listener: (event: Publication) => void): () => void {
        this.#publicationListeners.add(listener);
        return () => this.#publicationListeners.delete(listener);
    }

    #publish(u: Upload, remote = false): void {
        if (this.#dead || u.state !== 'COMPLETED' || u.result_deleted_at || this.#published.has(u.id)) return;
        // The persisted terminal record handles older local duplicates.
        if (this.#published.size >= 256) this.#published.delete(this.#published.values().next().value!);
        this.#published.add(u.id);
        const event = {...this.api.binding, upload_id: u.id, space_id: u.space_id, parent_id: u.parent_id};
        for (const listener of this.#publicationListeners) listener(event);
        if (!remote) this.#channel?.postMessage({published: u.id});
    }

    async #remotePublication(uploadId: string): Promise<void> {
        if (!this.#publicationListeners.size || this.#published.has(uploadId)) return;
        const listeners = [...this.#publicationListeners];
        try {
            const u = await this.api.get(uploadId, this.#lifetime.signal);
            if (listeners.some(listener => this.#publicationListeners.has(listener))) this.#publish(u, true);
        } catch { /* An unverified cross-tab hint cannot establish publication. */ }
    }

    readonly api: TransferApi;
    readonly records: RecordStore;
    readonly hash: HashFile;
    readonly lock: LockRunner;

    constructor(api: TransferApi, records: RecordStore, hash: HashFile, lock: LockRunner) {
        this.api = api;
        this.records = records;
        this.hash = hash;
        this.lock = lock;
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => this.#interruptSamples(), {signal: this.#lifetime.signal});
        }
        if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
            this.#channel = new BroadcastChannel(`anof-uploads|${api.binding.instance_id}|${api.binding.user_id}`);
            this.#channel.onmessage = ({data}) => {
                if (typeof data?.published === 'string') {
                    void this.#remotePublication(data.published);
                    return;
                }
                if (!this.#dead) {
                    if (data === 'history-deleted') this.#wakeRecordQueue();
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
        if (!this.#dead)
            for (const fn of this.#listeners)
                fn();
    }

    enqueue(files: File[], target: {
        space_id: string;
        id: string;
    }): void {
        if (this.#dead || !files.length)
            throw Error('请选择上传文件。');
        const jobs = files.map(file => {
            if (!Number.isSafeInteger(file.size) || BigInt(file.size) > FILE_LIMIT)
                throw Error('单文件上限为 1 TiB。');
            return {
                chunks: new UploadChunks(),
                progress: {name: file.name, size: String(file.size), confirmed: '0', hashed: 0, state: '正在准备'},
                file,
                space_id: target.space_id,
                parent_id: target.id,
                name: validateName(file.name)
            };
        });
        this.queue = this.queue.concat(jobs);
        if (this.#blocked) this.#showPending();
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

    retained(r: RecordValue): boolean {
        return this.#files.has(r.client_upload_id);
    }

    async continueRetained(r: RecordValue, signal = this.#lifetime.signal): Promise<void> {
        const file = this.#files.get(r.client_upload_id);
        if (!file)
            throw Error('请重新选择原文件。');
        const u = await this.resume(r, file, {signal});
        if (terminal(u.state)) throw Error('上传任务已结束，请核对上传历史。');
    }

    get panelQueue(): Job[] {
        // Preview the selection without displacing an active upload before verification.
        const job = this.#checkingPriority;
        if (!job || job.paused || !this.queue.includes(job)) return this.queue;
        return [job, ...this.queue.filter(other => other !== job)];
    }

    canPrioritize(item: Progress): boolean {
        if (item.terminal || item.state !== '等待上传' || this.#checkingPriority?.progress === item) return false;
        // The first slots are already assigned, even while an old chunk is finishing.
        let position = 0;
        for (const job of this.queue) {
            if (!job.record || job.paused) continue;
            if (job.progress === item) return position >= this.#limit;
            position++;
        }
        return false;
    }

    async prioritize(job: Job): Promise<void> {
        if (!job.record || !this.canPrioritize(job.progress))
            throw Error('优先上传需要当前页的等待任务。');
        // 先验证目标任务；失败不会中断当前文件。
        if (this.#controlPending)
            throw new ApiError('busy');
        const pending = new AbortController();
        this.#controlPending = pending;
        this.#checkingPriority = job;
        this.#emit();
        try {
            const u = await this.#verifyJob(job, pending.signal);
            if (!['OPEN', 'CREATING'].includes(u.state))
                throw Error(`${job.name}：优先上传需要等待状态，实际为 ${u.state}。`);
            if (this.#running.has(job) || job.paused || !this.queue.includes(job))
                throw Error('任务状态已改变，请重新核对。');
            if (!this.#scheduling || this.#dead) return;
            this.queue = [job, ...this.queue.filter(j => j !== job)];
            void this.start();
        } finally {
            this.#checkingPriority = undefined;
            this.#controlPending = undefined;
            this.#emit();
        }
    }

    pauseJob(job: Job): void {
        job.chunks.interrupt();
        job.paused = true;
        if (job.progress.state !== '名称冲突') job.progress.state = '已暂停';
        // Aborting fetch does not release the server's PATCH slot. Keep the
        // worker until its in-flight chunk is confirmed and saved.
        const worker = this.#running.get(job);
        if (worker && !worker.patching) worker.controller.abort();
        this.#emit();
    }

    #checkResume(r: RecordValue, signal: AbortSignal) {
        return checkResume(signal, async check => {
            await this.#identity(check);
            check.throwIfAborted();
            if (!this.#pump && performance.now() >= this.#policyUntil) await this.#loadPolicy(check);
            return this.#query(r, check);
        });
    }

    async #verifyJob(job: Job, signal: AbortSignal): Promise<Upload> {
        const r = job.record!;
        const digest = await this.#digests.read(r.client_upload_id, job.file, this.hash, signal, () => {});
        if (!this.queue.includes(job) || digest !== r.sha256) throw Error('原文件验证失败。');
        const u = await this.#checkResume(r, signal);
        signal.throwIfAborted();
        if (!this.queue.includes(job)) throw Error('任务状态已改变，请重新核对。');
        if (terminal(u.state)) await this.lock(r, async () => {
            signal.throwIfAborted();
            await this.#save(r, u);
        });
        return u;
    }

    async continueJob(job: Job, signal = this.#lifetime.signal): Promise<void> {
        if (job.progress.state === '名称冲突') throw Error('请先修改上传目标。');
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
        const pending = new AbortController();
        this.#controlPending = pending;
        try {
            await this.#running.get(job)?.done;
            const u = await this.#verifyJob(job, AbortSignal.any([signal, pending.signal]));
            if (!['OPEN', 'CREATING'].includes(u.state))
                throw Error(`${job.name}：继续上传需要可续传状态，实际为 ${u.state}。`);
            // Continuing a paused file joins the tail. Only priority may displace a running job.
            this.queue = [...this.queue.filter(j => j !== job), job];
            job.chunks = new UploadChunks();
            job.paused = false;
            job.progress.state = '等待上传';
            this.#scheduling = true;
            this.#emit();
            void this.start();
        } finally {
            this.#controlPending = undefined;
        }
    }

    async cancelItem(item: Progress): Promise<void> {
        if (!item.upload_id) {
            if (item.client_upload_id)
                throw Error('创建结果尚未确认，请先核对服务器。');
            const job = this.queue.find(j => j.progress === item);
            if (!job)
                throw Error('任务不在当前页面管理。');
            this.removePending(job);
            return;
        }
        if (this.#command || this.#controlBusy)
            throw new ApiError('busy');
        this.#command = true;
        try {
            const owned = this.queue.find(j => j.progress === item);
            if (owned) {
                this.pauseJob(owned);
                await this.#running.get(owned)?.done;
            }
            await this.deleteHistory(item.upload_id, true);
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

    async batchPage(items: Progress[], action: 'start' | 'pause' | 'cancel'): Promise<string> {
        if (items.length > 100)
            throw Error('批量操作最多 100 项。');
        // Preserve the queue order even if history is sorted by a different field.
        if (action === 'start') {
            const order = new Map(this.queue.map((j, i) => [j.progress, i]));
            items = [...items].sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
        }
        this.#batch = true;
        const results: BatchResult[] = [];
        try {
            if (action !== 'start') {
                for (const item of items) {
                    const job = this.queue.find(j => j.progress === item);
                    if (job)
                        this.pauseJob(job);
                }
                await Promise.all([...this.#running].filter(([j]) => items.includes(j.progress)).map(([, task]) => task.done));
            }
            for (const item of items) {
                if (this.#dead)
                    break;
                const job = this.queue.find(j => j.progress === item);
                try {
                    if (action !== 'cancel' && (!job || (action === 'start' && !job.paused))) {
                        results.push({name: item.name, outcome: 'SKIPPED', reason: '任务状态已变化。'});
                        continue;
                    }
                    if (action === 'start' && job) await this.continueJob(job);
                    if (action === 'cancel') await this.cancelItem(item);
                    results.push({outcome: 'SUCCEEDED'});
                } catch (e) {
                    results.push({
                        name: item.name, outcome: e instanceof ApiError && e.kind === 'unknown' ? 'UNKNOWN' : 'FAILED',
                        reason: e instanceof Error && !(e instanceof ApiError) ? e.message : describeFailure(e)
                    });
                }
            }
        } finally {
            this.#batch = false;
            this.#emit();
            void this.start();
        }
        return batchNotice({start: '继续上传', pause: '暂停上传', cancel: '取消上传'}[action], results);
    }

    async changeTarget(job: Job, target: {space_id: string; id: string}, name: string) {
        if (this.#dead || !this.queue.includes(job) || job.progress.state !== '名称冲突')
            throw Error('任务状态已改变，请核对上传列表。');
        name = validateName(name);
        if (job.record) return this.retarget(job.record, target, name);
        if (!job.digestKey || job.progress.client_upload_id) throw Error('尚未确认登记结果。');
        job.parent_id = target.id;
        job.space_id = target.space_id;
        job.name = job.progress.name = name;
        job.progress.state = '待登记';
        job.paused = false;
        this.#scheduling = true;
        this.#emit();
        void this.start();
    }

    removePending(job: Job): void {
        if (job.record || job.progress.client_upload_id)
            throw Error('请先暂停当前任务。');
        if (this.#preparing?.job === job) this.#preparing.controller.abort();
        this.queue = this.queue.filter(j => j !== job);
        this.progress = this.progress.filter(p => p !== job.progress);
        this.discardSelection(job.file);
        if (!this.queue.some(j => !j.record && !j.paused)) this.#unblock();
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

    async deleteHistory(uploadId: string, cancelFirst = false): Promise<void> {
        await this.#control(async (signal) => {
            let u = await this.api.get(uploadId, signal);
            await this.lock({...this.api.binding, client_upload_id: u.client_upload_id}, async () => {
                if (cancelFirst && (await this.foreignOwners([u.client_upload_id])).has(u.client_upload_id))
                    throw Error('无法操作，上传项目位于其他页面。');
                const record = (await this.records.list(this.api.binding)).find(r => r.client_upload_id === u.client_upload_id);
                if (record) bindUpload(u, record);
                if (cancelFirst && !terminal(u.state)) {
                    try {
                        await this.api.cancel(uploadId, signal);
                    } catch (error) {
                        if (!(error instanceof ApiError) || (error.kind !== 'unknown' && error.status !== 409)) throw error;
                    }
                    // Cancellation and publication may race. Only CANCELLED authorizes deletion.
                    u = await this.api.get(uploadId, signal);
                    if (record) bindUpload(u, record);
                }
                if (!terminal(u.state)) throw Error('任务尚未结束，保留历史记录。');
                if (record) await this.#save(record, u);
                const item = this.progress.find(p => p.upload_id === u.id);
                if (item) {
                    item.terminal = true;
                    item.state = u.state === 'CANCELLED' ? '已取消' : u.state === 'COMPLETED' ? '上传完成' : '上传失败';
                }
                this.queue = this.queue.filter(j => j.progress !== item);
                if (cancelFirst && u.state !== 'CANCELLED')
                    throw Error(`任务已结束（${u.state}），取消未确认，保留历史记录。`);
                try {
                    await this.api.deleteHistory(uploadId, signal);
                } catch (error) {
                    if (error instanceof ApiError && (error.kind === 'unknown' || error.status === 409)) {
                        // A missing record does not prove which request removed it.
                        await this.api.get(uploadId, signal).catch(() => undefined);
                    }
                    throw error;
                }
                signal.throwIfAborted();
                if (!this.#batch) this.notice = cancelFirst ? '上传任务已取消' : '上传记录已删除。';
                this.#channel?.postMessage('history-deleted');
            });
            // Resuming admission already reads capacity before the next registration.
            if (this.#blocked.endsWith('_RECORDS')) this.#wakeRecordQueue();
            else void this.api.capacity(signal).catch(() => undefined);
        });
    }

    #wakeRecordQueue(): void {
        if (!this.#blocked.endsWith('_RECORDS')) return;
        this.#unblock();
        this.#delay = 0;
        void this.start();
    }

    isActive(item: Progress): boolean {
        return [...this.#running.keys()].some(j => j.progress === item);
    }

    get pending(): boolean {
        return this.busy || this.queue.length > 0 || this.#files.size > 0;
    }

    clearQueue(): void {
        if (this.busy)
            return;
        const removed = new Set(this.queue.map(j => j.progress));
        this.#unblock();
        this.queue = [];
        this.progress = this.progress.filter(p => !removed.has(p));
        this.#emit();
    }

    pause(): void {
        this.#stop();
        this.#showPending();
        for (const job of this.queue) {
            if (!job.record) continue;
            job.paused = true;
            if (job.progress.state !== '名称冲突') job.progress.state = '已暂停';
        }
        this.#controller.abort();
        this.notice = '';
        this.#emit();
    }

    #stop(): void {
        this.#interruptSamples();
        this.#scheduling = false;
        this.#unblock();
        this.#controlPending?.abort();
        this.#pumpController.abort();
        for (const task of this.#running.values()) task.controller.abort();
        this.#wake?.();
    }

    destroy(): void {
        this.#stop();
        this.#dead = true;
        this.#lifetime.abort();
        clearTimeout(this.#notifyTimer);
        this.#channel?.close();
        this.#controller.abort();
        this.queue = [];
        this.progress = [];
        this.#digests = new FileDigests();
        for (const key of this.#owners.keys()) this.#release(key);
        this.#files.clear();
        this.current = null;
        this.#listeners.clear();
        this.#outcomes.clear();
        this.#publicationListeners.clear();
        this.#published.clear();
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
        if (u && !terminal(r.state) && saved && !terminal(saved.state)) this.#publish(u);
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
        const job = this.queue.find(j => j.progress.client_upload_id === next.client_upload_id);
        if (u && job && saved?.state !== u.state && r.state !== u.state) {
            if (u.state === 'COMPLETED')
                this.#outcome(u.name, 'success');
            else if (u.state === 'FAILED' || u.state === 'EXPIRED')
                this.#outcome(u.name, 'error');
        }
        if (job && next.upload_id)
            job.record = next;
        if (terminal(next.state)) {
            if ((job || saved && !terminal(saved.state)) && ['USER_ACTIVE', 'LOCAL'].includes(this.#blocked)) {
                this.#unblock();
                void this.start();
            }
            this.#release(next.client_upload_id);
            this.queue = this.queue.filter(j => j !== job);
        }
        if (u) {
            const p = this.progress.find(p => p.client_upload_id === next.client_upload_id);
            if (p) {
                p.upload_id = u.id;
                p.confirmed = u.offset;
                p.name = u.name;
                if (u.state === 'READY' && u.last_error === 'NAME_CONFLICT') {
                    if (p.state !== '名称冲突') this.#outcome(u.name, 'conflict');
                    p.state = '名称冲突';
                    if (job) {
                        job.paused = true;
                        job.parent_id = u.parent_id;
                        job.name = u.name;
                    }
                }
                p.terminal = terminal(u.state);
                if (p.terminal)
                    p.state = u.state === 'COMPLETED' ? '上传完成' : u.state === 'CANCELLED' ? '已取消' : '上传失败';
            }
        }
        if (u && terminal(u.state) && this.progress.length > 32) {
            const oldest = this.progress.findIndex(p => p.terminal);
            if (oldest >= 0) this.progress.splice(oldest, 1);
        }
        return next;
    }

    #reflect(u: Upload): void {
        if (this.#running.size <= 1) {
            this.current = u;
            this.confirmed = u.offset;
        }
    }

    async #query(r: RecordValue, signal: AbortSignal): Promise<Upload> {
        signal.throwIfAborted();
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
        signal.throwIfAborted();
        bindUpload(u, r);
        matchHead(u, await this.api.head(u.id, signal));
        signal.throwIfAborted();
        return u;
    }

    async #read(r: RecordValue, signal: AbortSignal): Promise<Upload> {
        const u = await this.#query(r, signal);
        this.#reflect(u);
        this.#emit();
        return u;
    }

    async #run(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
        try {
            await this.#control(action);
        } catch (error) {
            if (this.#dead || this.#controller.signal.aborted) return;
            this.notice = error instanceof ApiError ? describeFailure(error) : error instanceof Error ? error.message : '传输失败，请核对。';
            this.#emit();
        }
    }

    async #control<T>(action: (signal: AbortSignal) => Promise<T>, verifyIdentity = true): Promise<T> {
        if (this.#controlBusy || this.#dead) throw new ApiError('busy');
        this.#controlBusy = true;
        this.notice = '';
        this.#controller = new AbortController();
        const signal = this.#controller.signal;
        this.#emit();
        try {
            if (verifyIdentity) await this.#identity(signal);
            signal.throwIfAborted();
            return await action(signal);
        } finally {
            this.revision++;
            this.#controlBusy = false;
            this.#emit();
            this.#wake?.();
        }
    }

    get registrationPaused(): boolean {
        return !this.#scheduling && !this.#dead;
    }

    #showPending(): void {
        const visible = new Set(this.progress);
        for (const job of this.queue) {
            if (job.record || job.progress.client_upload_id || job.paused) continue;
            job.progress.state = '待登记';
            if (!visible.has(job.progress)) this.progress.push(job.progress);
        }
    }

    #unblock(): void {
        clearTimeout(this.#retry);
        this.#retry = undefined;
        this.#blocked = '';
    }

    get recordsFull(): boolean {
        return this.#blocked === 'LOCAL';
    }

    get capacityNotice(): string {
        if (this.#blocked.endsWith('_RECORDS')) return '上传记录已满，请删除已结束的上传记录或联系管理员。';
        return this.#blocked === 'LOCAL' ? new RecordsFull().message : '';
    }

    #defer(reason: string): void {
        if (this.#dead || !this.#scheduling || !this.queue.some(j => !j.record && !j.paused)) return;
        this.#blocked = reason;
        this.#showPending();
        const records = reason.endsWith('_RECORDS');
        const minimum = records ? 60000 : reason === 'USER_ACTIVE' ? 3000 : 10000;

        this.#delay = Math.min(records ? 300000 : 60000, Math.max(minimum, this.#delay * 2));
        this.#retry = setTimeout(() => {
            this.#unblock();
            void this.start();
        }, this.#delay);
        this.#emit();
    }

    #policy(signal: AbortSignal): Promise<void> {
        if (this.#refreshPolicy) return this.#refreshPolicy;
        this.#refreshPolicy = this.#loadPolicy(signal).finally(() => { this.#refreshPolicy = undefined; });
        return this.#refreshPolicy;
    }

    #interruptSamples(): void {
        for (const job of this.#running.keys()) job.chunks.interrupt();
    }

    async #loadPolicy(signal: AbortSignal): Promise<void> {
        const policy = await this.api.policy(signal).catch(() => ({limit: 1, rate: 0}));
        signal.throwIfAborted();
        const increased = policy.limit > this.#limit;
        // Budget at most four seconds of the account's shared rate per chunk.
        const rateCap = policy.rate ? Math.floor(policy.rate * 1024 * 4 / policy.limit) : Infinity;
        if (this.#limit !== policy.limit || this.#rateCap !== rateCap) this.#interruptSamples();
        this.#limit = policy.limit;
        this.#rateCap = rateCap;
        this.#policyUntil = performance.now() + 15000;
        // A worker may be the only caller refreshing policy while the pump sleeps.
        if (increased) {
            if (this.#preparing) this.#dispatch();
            this.#wake?.();
        }
    }

    async start(): Promise<void> {
        if (this.#pump) {
            this.#wake?.();
            return this.#pump;
        }
        if (this.#dead || this.#command || this.#batch || !this.#scheduling || !this.queue.some(j => !j.paused && (j.record || !this.#blocked))) return;
        this.notice = '';
        this.#pumpController = new AbortController();
        const signal = this.#pumpController.signal;
        this.#pump = this.#drain(signal).catch(e => {
            if (signal.aborted) return;
            this.notice = e instanceof ApiError ? describeFailure(e) : e.message;
            this.#scheduling = false;
            this.#showPending();
        }).finally(() => {
            this.#pump = undefined;
            this.#emit();
            if (this.queue.some(j => !j.paused && (j.record || !this.#blocked))) void this.start();
        });
        return this.#pump;
    }

    async #drain(signal: AbortSignal): Promise<void> {
        await this.#identity(signal);
        if (performance.now() >= this.#policyUntil) await this.#policy(signal);
        let slots = 0;
        while (this.#scheduling) {
            if (this.#command || this.#batch) {
                await new Promise<void>(resolve => { this.#wake = resolve; });
                this.#wake = undefined;
                continue;
            }
            if (performance.now() >= this.#policyUntil) await this.#policy(signal);
            signal.throwIfAborted();
            this.#dispatch();
            const job = this.queue.find(j => !j.paused && !j.record);
            if (job && !this.#blocked) {
                if (!slots) {
                    // Counts can be stale. Only POST can confirm admission.
                    const capacity = await this.api.capacity(signal).catch(() => null);
                    signal.throwIfAborted();
                    if (!this.queue.includes(job)) continue;
                    if (capacity) {
                        const records = capacity.recordLimit ? capacity.recordLimit - Number(capacity.records) : Infinity;
                        const active = capacity.activeLimit - Number(capacity.active);
                        if (records <= 0 || active <= 0) {
                            this.#defer(records <= 0 ? 'USER_RECORDS' : 'USER_ACTIVE');
                            continue;
                        }
                        slots = Math.min(active, records, 32);
                    } else slots = 1;
                }
                const controller = new AbortController();
                this.#preparing = {job, controller};
                try {
                    await this.#register(job, AbortSignal.any([signal, controller.signal]));
                } finally {
                    this.#preparing = undefined;
                }
                slots = this.#blocked ? 0 : slots - 1;
                continue;
            }
            if (!this.#running.size) break;
            await new Promise<void>(resolve => { this.#wake = resolve; });
            this.#wake = undefined;
        }
        await Promise.all([...this.#running.values()].map(task => task.done));
    }

    #dispatch(): void {
        if (this.#dead || !this.#scheduling || this.#command || this.#batch) return;
        for (const job of this.queue) {
            if (this.#running.size >= this.#limit) break;
            if (!job.record || job.paused || this.#preparing?.job === job || this.#running.has(job)) continue;
            const controller = new AbortController();
            const done = Promise.resolve().then(() => this.#send(job, controller.signal)).finally(() => {
                this.#running.delete(job);
                if (!job.progress.terminal && job.progress.state !== '等待上传') this.pauseJob(job);
                this.revision++;
                this.#emit();
                // Admission can still be hashing a later file when a payload slot opens.
                if (this.#preparing && performance.now() < this.#policyUntil) this.#dispatch();
                this.#wake?.();
            });
            this.#running.set(job, {controller, done});
            job.progress.state = '正在上传';
            this.#emit();
        }
    }

    async #send(job: Job, signal: AbortSignal): Promise<void> {
        try {
            await this.lock(job.record!, async () => {
                signal.throwIfAborted();
                const sha = await this.#digests.read(job.record!.client_upload_id, job.file, this.hash, signal,
                    n => { job.progress.hashed = n; });
                if (sha !== job.record!.sha256) throw Error('原文件验证失败。');
                try {
                    const u = await this.#read(job.record!, signal);
                    const saved = await this.#save(job.record!, u);
                    await this.#continue(saved, u, job, signal);
                } catch (e) {
                    await this.#reconcileFailure(job.record!, signal);
                    throw e;
                }
            });
        } catch (e) {
            if (signal.aborted || job.progress.state === '名称冲突') return;
            this.notice = e instanceof Error && !(e instanceof ApiError) ? e.message : describeFailure(e);
            if (!job.progress.terminal) this.#outcome(job.name, 'warning');
        }
    }

    async #register(job: Job, signal: AbortSignal): Promise<void> {
        const key = {...this.api.binding, client_upload_id: crypto.randomUUID()};
        let attempted = false;
        let rejected: ApiError | undefined;
        try {
            await this.lock(key, async () => {
                if (job.digestKey) {
                    this.#digests.rebind(job.file, job.digestKey, key.client_upload_id);
                    delete job.digestKey;
                }
                const sha256 = await this.#digests.read(key.client_upload_id, job.file, this.hash, signal, n => { job.progress.hashed = n; });
                signal.throwIfAborted();
                if (!this.queue.includes(job)) return;
                const time = now();
                let r: RecordValue = {
                    ...key, record_version: 1, upload_id: null, space_id: job.space_id,
                    parent_id: job.parent_id, name: job.name, size: String(job.file.size),
                    sha256, confirmed_offset: '0', state: 'INITIAL', created_at: time, updated_at: time
                };
                job.progress.client_upload_id = r.client_upload_id;
                await this.#own(r.client_upload_id);
                signal.throwIfAborted();
                await this.#save(r);
                this.#files.set(r.client_upload_id, job.file);
                try {
                    signal.throwIfAborted();
                    r = await this.#save({...r, state: 'UNCERTAIN'});
                    signal.throwIfAborted();
                } catch (e) {
                    // No POST has been attempted. Release only this unused key.
                    await this.records.remove(r);
                    throw e;
                }
                let accepted = false;
                try {
                    attempted = true;
                    const u = await this.api.create(r, signal);
                    accepted = true;
                    job.record = await this.#save(r, u);
                    job.progress.upload_id = u.id;
                    job.progress.state = '等待上传';
                } catch (e) {
                    // A failed local save after acceptance cannot authorize a new registration.
                    if (!accepted && e instanceof ApiError && e.kind === 'rejected' && e.code !== 'UPLOAD_KEY_CONFLICT') {
                        await this.records.remove(r);
                        rejected = e;
                    } else {
                        await this.#reconcileFailure(r, signal);
                        if (job.record?.upload_id) job.progress.upload_id = job.record.upload_id;
                    }
                    throw e;
                }
            });
            this.#delay = 0;
        } catch (e) {
            if (!job.record) {
                const conflict = rejected?.status === 409 && rejected.code === 'NAME_CONFLICT';
                const limited = rejected?.status === 429 && rejected.code === 'UPLOAD_LIMIT_REACHED';
                const full = !attempted && e instanceof RecordsFull;
                this.#release(key.client_upload_id, conflict || limited || full);
                delete job.progress.client_upload_id;
                if (conflict && !this.#dead && this.queue.includes(job)) {
                    job.digestKey = key.client_upload_id;
                    job.progress.state = '名称冲突';
                    this.#outcome(job.name, 'conflict');
                    job.paused = true;
                    if (!this.progress.includes(job.progress)) this.progress = [...this.progress, job.progress];
                    this.#emit();
                    return;
                }
                if (full || limited) {
                    job.digestKey = key.client_upload_id;
                    this.#defer(full ? 'LOCAL' : rejected?.reason || 'INSTANCE_ACTIVE');
                    return;
                }
                if (signal.aborted && job.progress.state === '待登记' && !this.#scheduling && !this.#dead && !attempted) return;
                this.queue = this.queue.filter(j => j !== job);
                this.progress = this.progress.filter(p => p !== job.progress);
                this.#emit();
            } else if (!job.progress.terminal) this.pauseJob(job);
            if (signal.aborted) return;
            const reason = rejected?.code === 'STORAGE_BUDGET_EXCEEDED'
                ? '实例存储预算不足。待清理的文件和上传预留也占用预算，请联系管理员核对。'
                : e instanceof Error && !(e instanceof ApiError) ? e.message : describeFailure(e);
            this.#outcome(`${job.name}（${reason}）`, rejected ? 'error' : 'warning');
        } finally {
            if (job.progress.upload_id && !this.#dead) {
                this.#show(job.progress);
                this.revision++;
                this.#emit();
            }
        }
    }

    discardSelection(file: File): void {
        if (![...this.#files.values()].includes(file)) this.#digests.forget(file);
    }

    async resume(r: RecordValue, file: File, options: {
        signal?: AbortSignal;
        progress?: (offset: number | null) => void;
    } = {}): Promise<Upload> {
        const key = r.client_upload_id;
        if (!bound(r, this.api.binding)) throw Error('恢复记录不属于当前身份。');
        if (String(file.size) !== r.size) throw Error('重新选择的文件长度不同，拒绝恢复。');
        const previous = this.queue.find(job => job.progress.client_upload_id === key);
        if (previous && !previous.paused) throw Error('当前文件已在上传队列中。');

        return this.#control(async control => {
            const signal = options.signal ? AbortSignal.any([control, options.signal]) : control;
            if (previous) await this.#running.get(previous)?.done;
            signal.throwIfAborted();
            const owned = this.#owners.has(key);
            let handedOff = false;
            try {
                const {u, saved} = await this.lock(r, async () => {
                    signal.throwIfAborted();
                    const sha = await this.#digests.read(key, file, this.hash, signal, n => {
                        if (!signal.aborted) options.progress?.(n);
                    });
                    signal.throwIfAborted();
                    if (sha !== r.sha256) throw Error('重新选择的文件摘要不同，拒绝恢复。');
                    options.progress?.(null);
                    const u = await this.#checkResume(r, signal);
                    signal.throwIfAborted();
                    if (!terminal(u.state)) await this.#own(key);
                    signal.throwIfAborted();
                    const saved = await this.#save(r, u);
                    return {u, saved};
                });
                // Dispatch only after the record lock has been released.
                signal.throwIfAborted();
                if (terminal(u.state)) {
                    this.#reflect(u);
                    this.phase = u.result_deleted_at ? '历史结果已删除，不会重新上传' : `上传已终止：${u.state}`;
                    return u;
                }
                const progress = this.progress.find(p => p.client_upload_id === key) ?? {
                    client_upload_id: key, name: u.name, size: u.length, hashed: file.size,
                    confirmed: u.offset, state: '等待上传'
                };
                Object.assign(progress, {upload_id: u.id, confirmed: u.offset, state: '等待上传', hashed: file.size});
                this.#files.set(key, file);
                this.#show(progress);
                this.queue = this.queue.filter(job => job.progress.client_upload_id !== key);
                this.queue.push({chunks: new UploadChunks(), record: saved, file, progress, name: u.name, space_id: u.space_id, parent_id: u.parent_id});
                handedOff = true;
                this.#scheduling = true;
                void this.start();
                return u;
            } finally {
                if (!handedOff && !owned && this.#owners.has(key)) this.#release(key);
            }
        }, false);
    }

    async #patch(job: Job, u: Upload, body: Blob, signal: AbortSignal): Promise<string> {
        const worker = this.#running.get(job);
        if (worker) worker.patching = true;
        try {
            return await this.api.patch(u, body, signal);
        } finally {
            if (worker) worker.patching = false;
        }
    }

    async #continue(r: RecordValue, initial: Upload, job: Job, signal: AbortSignal): Promise<void> {
        const {file, chunks} = job;
        let u = initial;
        this.#reflect(u);
        this.#emit();
        let retries = 0;
        if (u.state === 'OPEN') {
            while (BigInt(u.offset) < BigInt(u.length)) {
                signal.throwIfAborted();
                if (performance.now() >= this.#policyUntil) {
                    await this.#policy(this.#running.size ? this.#pumpController.signal : signal);
                    signal.throwIfAborted();
                }
                // Yield on a confirmed chunk boundary for priority changes and reduced limits.
                // The first limit eligible jobs own the slots. Promoting one file
                // pushes the last slot holder to the front of the waiting queue.
                const eligible = this.queue.filter(j => j.record && !j.paused);
                const index = eligible.indexOf(job);
                if (index < 0) return;
                if (index >= this.#limit) {
                    chunks.interrupt();
                    job.progress.state = '等待上传';
                    return;
                }
                const start = offsetNumber(u.offset);
                const end = start + chunks.begin(file.size - start, u.max_patch_bytes, this.#rateCap);
                r = await this.#save({...r, state: 'UNCERTAIN'});
                signal.throwIfAborted();
                this.phase = '正在发送分块（以服务器确认偏移为准）';
                this.#emit();
                try {
                    const offset = await this.#patch(job, u, file.slice(start, end), signal);
                    u = {...u, offset};
                    retries = 0;
                } catch (e) {
                    chunks.interrupt();
                    if (!signal.aborted && (!(e instanceof ApiError) || e.kind === 'unknown')) {
                        // A fetch failure can mean that the backing file has changed.
                        try {
                            await file.slice(start, start + 1).arrayBuffer();
                        } catch {
                            this.#digests.forget(file);
                            this.#release(r.client_upload_id);
                            this.queue = this.queue.filter(j => j !== job);
                            throw Error('原文件无法读取，请重新选择文件。');
                        }
                    }
                    if (job.paused || !(e instanceof ApiError) || retries >= 3) throw e;
                    const limited = e.status === 429 && e.code === 'UPLOAD_CONCURRENCY_LIMIT_REACHED';
                    const busy = e.status === 409 && e.code === 'UPLOAD_BUSY';
                    const unavailable = e.status === 503 && e.code === 'TEMPORARILY_UNAVAILABLE';
                    if (!limited && !busy && !unavailable) throw e;
                    // A previous PATCH can still occupy its server slot during handoff.
                    // Reconcile and try that slot once before reducing parallelism.
                    if (limited && retries > 0 && this.#limit > 1) {
                        this.#limit--;
                        this.#interruptSamples();
                    }
                    await wait(500 * 2 ** retries++, signal);
                    u = await this.#read(r, signal);
                    r = await this.#save(r, u);
                    if (u.state !== 'OPEN') return;
                    continue;
                }
                r = await this.#save(r, u);
                if (!signal.aborted && !job.paused) chunks.confirmed();
                this.#reflect(u);
                this.#emit();
                // A pause on the final chunk must also defer publication.
                if (job.paused) return;
            }
            signal.throwIfAborted();
            r = await this.#save({...r, state: 'UNCERTAIN'});
            signal.throwIfAborted();
            u = await this.api.complete(u, signal);
            r = await this.#save(r, u);
        }
        const creating = u.state === 'CREATING';
        const checked = await this.#poll(r, u, signal);
        if (creating && checked?.state === 'OPEN') {
            const saved = await this.#save(r, checked);
            await this.#continue(saved, checked, job, signal);
        }
    }

    async #poll(r: RecordValue, initial: Upload, signal: AbortSignal): Promise<Upload> {
        let u = initial;
        const deadline = performance.now() + 60000;
        for (let attempt = 0; (['CREATING', 'VERIFYING', 'COMMITTING'].includes(u.state) || (u.state === 'READY' && u.last_error === null)) && attempt < 20 && performance.now() < deadline; attempt++) {
            this.phase = '服务器已接纳，尚未确认上传';
            this.#emit();
            await wait(500, signal);
            const remaining = Math.max(1, Math.floor(deadline - performance.now()));
            u = await this.api.get(u.id, AbortSignal.any([signal, AbortSignal.timeout(remaining)]));
            bindUpload(u, r);
            r = await this.#save(r, u);
        }
        this.#reflect(u);
        if (u.state === 'READY' && u.last_error && u.last_error !== 'NAME_CONFLICT')
            this.#outcome(u.name, 'error');
        this.phase = u.state === 'COMPLETED' ? (u.result_deleted_at ? '历史结果已删除，不会重新上传' : '上传已确认') : u.state === 'READY' && u.last_error !== null ? '等待用户选择目标并明确再次完成' : terminal(u.state) ? `上传已终止：${u.state}` : '仍待服务器处理，请稍后明确检查';
        this.#emit();
        return u;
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
        return this.#control(signal => this.lock(r, async () => {
            if (target.space_id !== r.space_id)
                throw Error('完成目标必须位于原空间。');
            const u = await this.#read(r, signal);
            if (u.state !== 'READY' || !u.last_error || u.offset !== u.length)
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
        return this.#control(() => this.lock(r, async () => {
            if ((await this.foreignOwners([r.client_upload_id])).has(r.client_upload_id))
                throw Error('无法操作，上传项目位于其他页面。');
            await this.records.remove(r);
            this.#release(r.client_upload_id);
            this.queue = this.queue.filter(j => j.progress.client_upload_id !== r.client_upload_id);
            this.progress = this.progress.filter(p => p.client_upload_id !== r.client_upload_id);
        }));
    }
}
