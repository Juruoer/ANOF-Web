declare module 'jsmediatags/dist/jsmediatags.min.js' {
    class Reader {
        constructor(file: Blob);
        setTagsToRead(tags: string[]): this;
        read(callbacks: {
            onSuccess: (result: {tags: {picture?: {data: number[]}}}) => void;
            onError: () => void;
        }): void;
    }
    export default {Reader};
}
