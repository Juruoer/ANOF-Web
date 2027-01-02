import {ApiClient} from '../api/client.ts';
import {serverInfo} from './protocol.ts';

// Public metadata must survive cancellation of the previous account's requests.
export function readServerInfo(origin: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
    return new ApiClient(origin, fetcher).request('/api/v1/server/info', {
        status: 200, signal, identity: false, responseLimit: 65536, decode: serverInfo
    });
}
