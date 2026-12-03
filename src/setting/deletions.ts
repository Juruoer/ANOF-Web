import {invalid, object, page, text} from '../api/decode.ts';
import {DEFAULT_PAGE_SIZE} from '../api/pagination.ts';
import {deletionTask, type DeletionState} from '../auth/deletion.ts';

export function deletionPage(value: unknown, state?: DeletionState) {
    const result = page(value, item => {
        const {login_name, ...snapshot} = object(item);
        const task = deletionTask(snapshot);
        const login = login_name === null ? null : text(login_name, 32, 3);
        if (login !== null && (task.state === 'COMPLETED' || !/^[a-z][a-z0-9_-]{2,31}$/u.test(login))) return invalid();
        if (state !== undefined && task.state !== state) return invalid();
        return {...task, login_name: login};
    });
    if (result.items.length > DEFAULT_PAGE_SIZE || new Set(result.items.map(item => item.user_id)).size !== result.items.length) return invalid();
    for (let i = 1; i < result.items.length; i++) {
        const prev = result.items[i - 1]!, next = result.items[i]!;
        if (prev.accepted_at < next.accepted_at || (prev.accepted_at === next.accepted_at && prev.user_id >= next.user_id)) return invalid();
    }
    return result;
}
