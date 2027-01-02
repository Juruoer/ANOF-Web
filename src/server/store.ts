import {onScopeDispose, ref, shallowRef} from 'vue';
import {ApiError} from '../api/errors.ts';
import {readServerInfo} from './api.ts';
import type {Capabilities} from './protocol.ts';

export function useServerInfo(origin: string) {
    const capabilities = shallowRef<Capabilities>();
    const serverFailure = ref('');
    const controller = new AbortController();
    const {signal} = controller;
    onScopeDispose(() => controller.abort());

    async function checkServer() {
        serverFailure.value = '';
        try {
            const result = await readServerInfo(origin, signal);
            if (!signal.aborted) capabilities.value = result;
        } catch (error) {
            if (signal.aborted) return;
            serverFailure.value = error instanceof ApiError && (error.kind === 'protocol' || error.status === 404)
                ? '无法识别服务器能力，请检查服务版本和代理配置。'
                : '暂时无法获取服务器能力，请稍后重试。';
        }
    }

    void checkServer();
    return {capabilities, serverFailure, checkServer};
}
