export async function sleep(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export function toTimestampMs(value: string | Date | null | undefined): number | null {
    if (!value)
        return null;
    if (typeof value === "string") {
        const date = new Date(value);
        return isNaN(date.getTime()) ? null : date.getTime();
    }
    return isNaN(value.getTime()) ? null : value.getTime();
}
