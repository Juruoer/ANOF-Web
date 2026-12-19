const MiB = 1024 * 1024;
const MIN_TARGET = 64 * 1024;
const MAX_TARGET = 8 * MiB;

// One instance per upload. Only a fully acknowledged and persisted PATCH is a sample.
export class UploadChunks {
    #target = MiB;
    #fast = 0;
    #started: number | undefined;

    begin(remaining: number, serverLimit: number, rateCap: number): number {
        const bytes = Math.min(this.#target, remaining, serverLimit, rateCap);
        if (bytes < this.#target || (typeof document !== 'undefined' && document.hidden)) {
            this.interrupt();
        } else {
            this.#started = performance.now();
        }
        return bytes;
    }

    interrupt(): void {
        this.#started = undefined;
        this.#fast = 0;
    }

    confirmed(): void {
        if (this.#started === undefined) return;
        const elapsed = performance.now() - this.#started;
        this.#started = undefined;
        if (elapsed > 3000) {
            this.#target = Math.max(MIN_TARGET, this.#target / 2);
        } else if (this.#target < MAX_TARGET && elapsed <= (this.#target === 4 * MiB ? 800 : 1250)) {
            if (++this.#fast < 2) return;
            this.#target *= 2;
        }
        this.#fast = 0;
    }
}
