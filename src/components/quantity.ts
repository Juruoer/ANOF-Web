import {decimal} from '../api/decode.ts';

const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB'] as const;

export function formatBytes(value: string): string {
    const bytes = BigInt(decimal(value));
    let unit = 0, divisor = 1n;
    while (unit < units.length - 1 && bytes >= divisor * 1024n) {
        unit++;
        divisor *= 1024n;
    }
    if (!unit) return `${bytes} B`;
    // 截断两位小数，不把边界以下的值显示成下一单位。
    const scaled = bytes * 100n / divisor;
    return `${scaled / 100n}.${String(scaled % 100n).padStart(2, '0')} ${units[unit]}`;
}

export function quotaPercent(used: string, limit: string): number {
    const amount = BigInt(decimal(used)), maximum = BigInt(decimal(limit));
    if (!maximum) return amount ? 100 : 0;
    return Number((amount >= maximum ? 10000n : amount * 10000n / maximum)) / 100;
}

export function exactBytes(value: string): string {
    return `${formatBytes(value)}（${decimal(value)} 字节）`;
}
