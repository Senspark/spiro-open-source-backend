import {describe, it, expect} from 'vitest';

// This test verifies JS Date.setMonth() rolls the year when adding 1 month from December
// and that getMonth() is zero-based (0 = January, 11 = December).

describe('Date.setMonth rollover behavior', () => {
    it('adds 1 month to December and rolls year to next year', () => {
        const d = new Date('2025-12-15T00:00:00Z');
        const beforeYear = d.getUTCFullYear();
        const beforeMonth = d.getUTCMonth(); // 11 for December

        d.setUTCMonth(d.getUTCMonth() + 1);

        expect(beforeYear).toBe(2025);
        expect(beforeMonth).toBe(11);

        expect(d.getUTCFullYear()).toBe(2026);
        expect(d.getUTCMonth()).toBe(0); // January
        expect(d.getUTCDate()).toBe(15);
    });

    it('clarifies zero-based months: getMonth returns 0..11, 12 never occurs', () => {
        const months = Array.from({length: 12}, (_, i) => i);
        for (const m of months) {
            const d = new Date(Date.UTC(2025, m, 1));
            expect(d.getUTCMonth()).toBe(m);
            expect(d.getUTCMonth()).toBeLessThan(12);
        }
    });
});
