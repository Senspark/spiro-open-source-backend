export function toNumberOrNull(value: any): number | null {
    if (typeof value === 'number' && !isNaN(value)) {
        return value;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const num = Number(value);
        return isNaN(num) ? null : num;
    }
    return null;
}

export function toNumberOrZero(value: any): number {
    if (typeof value === 'number' && !isNaN(value)) {
        return value;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const num = Number(value);
        return isNaN(num) ? 0 : num;
    }
    return 0;
}
