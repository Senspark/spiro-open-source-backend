import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {IndexedExpiringMap} from '../IndexedExpiringMap';

describe('IndexedExpiringMap', () => {
    let map: IndexedExpiringMap<number, { name: string; value: number }, string>;
    let getNowSpy: ReturnType<typeof vi.spyOn>;

    const mockTime = (timestamp: number) => {
        if (getNowSpy) {
            getNowSpy.mockReturnValue(timestamp);
        }
    };

    afterEach(() => {
        if (map) {
            map.destroy();
        }
        if (getNowSpy) {
            getNowSpy.mockRestore();
        }
    });

    describe('Basic Operations', () => {
        beforeEach(() => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(1000, 100);
        });

        it('should store and retrieve value by primary key', () => {
            const value = {name: 'test', value: 123};
            map.set(1, value);

            const retrieved = map.get(1);
            expect(retrieved).toEqual(value);
        });

        it('should store and retrieve value with secondary key', () => {
            const value = {name: 'test', value: 123};
            map.set(1, value, 'secondary-key');

            const retrieved = map.getBySecondary('secondary-key');
            expect(retrieved).toEqual(value);
        });

        it('should return undefined for non-existent primary key', () => {
            expect(map.get(999)).toBeUndefined();
        });

        it('should return undefined for non-existent secondary key', () => {
            expect(map.getBySecondary('non-existent')).toBeUndefined();
        });

        it('should update existing entry with new value', () => {
            const value1 = {name: 'test1', value: 123};
            const value2 = {name: 'test2', value: 456};

            map.set(1, value1);
            map.set(1, value2);

            expect(map.get(1)).toEqual(value2);
        });

        it('should update secondary index when updating entry', () => {
            const value1 = {name: 'test1', value: 123};
            const value2 = {name: 'test2', value: 456};

            map.set(1, value1, 'key1');
            map.set(1, value2, 'key2');

            expect(map.getBySecondary('key1')).toBeUndefined();
            expect(map.getBySecondary('key2')).toEqual(value2);
        });

        it('should delete entry by primary key', () => {
            const value = {name: 'test', value: 123};
            map.set(1, value, 'secondary');

            const deleted = map.delete(1);
            expect(deleted).toBe(true);
            expect(map.get(1)).toBeUndefined();
            expect(map.getBySecondary('secondary')).toBeUndefined();
        });

        it('should return false when deleting non-existent entry', () => {
            expect(map.delete(999)).toBe(false);
        });

        it('should clear all entries', () => {
            map.set(1, {name: 'test1', value: 1}, 'key1');
            map.set(2, {name: 'test2', value: 2}, 'key2');
            map.set(3, {name: 'test3', value: 3});

            map.clear();

            expect(map.size).toBe(0);
            expect(map.get(1)).toBeUndefined();
            expect(map.get(2)).toBeUndefined();
            expect(map.get(3)).toBeUndefined();
            expect(map.getBySecondary('key1')).toBeUndefined();
            expect(map.getBySecondary('key2')).toBeUndefined();
        });

        it('should report correct size', () => {
            expect(map.size).toBe(0);

            map.set(1, {name: 'test1', value: 1});
            expect(map.size).toBe(1);

            map.set(2, {name: 'test2', value: 2});
            expect(map.size).toBe(2);

            map.delete(1);
            expect(map.size).toBe(1);

            map.clear();
            expect(map.size).toBe(0);
        });
    });

    describe('Existence Checks', () => {
        beforeEach(() => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(1000, 100);
            getNowSpy = vi.spyOn(map as any, 'getNow');
        });

        it('should correctly check primary key existence with has()', () => {
            map.set(1, {name: 'test', value: 123});

            expect(map.has(1)).toBe(true);
            expect(map.has(999)).toBe(false);
        });

        it('should correctly check secondary key existence with hasSecondary()', () => {
            map.set(1, {name: 'test', value: 123}, 'secondary');

            expect(map.hasSecondary('secondary')).toBe(true);
            expect(map.hasSecondary('non-existent')).toBe(false);
        });

        it('should return false for expired entries in has()', () => {
            mockTime(1000);
            map.set(1, {name: 'test', value: 123});

            expect(map.has(1)).toBe(true);

            mockTime(2001); // Expire the entry (1000 + 1000 < 2001)

            expect(map.has(1)).toBe(false);
        });

        it('should return false for expired entries in hasSecondary()', () => {
            mockTime(1000);
            map.set(1, {name: 'test', value: 123}, 'secondary');

            expect(map.hasSecondary('secondary')).toBe(true);

            mockTime(2001); // Expire the entry (1000 + 1000 < 2001)

            expect(map.hasSecondary('secondary')).toBe(false);
        });
    });

    describe('TTL and Expiration', () => {
        beforeEach(() => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(1000, 100);
            getNowSpy = vi.spyOn(map as any, 'getNow');
        });

        it('should expire entries after TTL', () => {
            const value = {name: 'test', value: 123};

            getNowSpy.mockReturnValue(1000);
            map.set(1, value); // expiresAt = 1000 + 1000 = 2000

            // First access - still valid, refreshes TTL
            getNowSpy.mockReturnValue(1999);
            expect(map.get(1)).toEqual(value); // expiresAt refreshes to 1999 + 1000 = 2999

            // Second access - expired (time > refreshed expiry)
            getNowSpy.mockReturnValue(3000);
            expect(map.get(1)).toBeUndefined(); // 3000 > 2999, so expired
        });

        it('should refresh TTL on get() access', () => {
            const value = {name: 'test', value: 123};

            getNowSpy.mockReturnValue(1000);
            map.set(1, value); // expiresAt = 2000

            getNowSpy.mockReturnValue(1800);
            expect(map.get(1)).toEqual(value); // expiresAt refreshes to 2800

            getNowSpy.mockReturnValue(2600);
            expect(map.get(1)).toEqual(value); // expiresAt refreshes to 3600

            getNowSpy.mockReturnValue(3400);
            expect(map.get(1)).toEqual(value); // 3400 < 3600, still valid
        });

        it('should refresh TTL on getBySecondary() access', () => {
            const value = {name: 'test', value: 123};

            getNowSpy.mockReturnValue(1000);
            map.set(1, value, 'secondary'); // expiresAt = 2000

            getNowSpy.mockReturnValue(1800);
            expect(map.getBySecondary('secondary')).toEqual(value); // expiresAt refreshes to 2800

            getNowSpy.mockReturnValue(2600);
            expect(map.getBySecondary('secondary')).toEqual(value); // expiresAt refreshes to 3600

            getNowSpy.mockReturnValue(3400);
            expect(map.getBySecondary('secondary')).toEqual(value); // 3400 < 3600, still valid
        });

        it('should remove expired entries when accessed', () => {
            const value = {name: 'test', value: 123};

            getNowSpy.mockReturnValue(1000);
            map.set(1, value, 'secondary'); // expiresAt = 2000

            getNowSpy.mockReturnValue(2001); // Expire entry

            expect(map.get(1)).toBeUndefined();
            expect(map.size).toBe(0);
            expect(map.getBySecondary('secondary')).toBeUndefined();
        });
    });

    describe('Automatic Cleanup', () => {
        beforeEach(() => {
            getNowSpy = vi.spyOn(IndexedExpiringMap.prototype as any, 'getNow');
        });

        it('should automatically clean up expired entries', () => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(1000, 500);

            getNowSpy.mockReturnValue(1000);
            map.set(1, {name: 'test1', value: 1}); // expiresAt = 2000
            map.set(2, {name: 'test2', value: 2}); // expiresAt = 2000

            expect(map.size).toBe(2);

            getNowSpy.mockReturnValue(1600);
            map.set(3, {name: 'test3', value: 3}); // expiresAt = 2600

            expect(map.size).toBe(3);

            // Test expiration by accessing entries after they should expire
            getNowSpy.mockReturnValue(2100);
            expect(map.get(1)).toBeUndefined(); // 2100 > 2000, expired
            expect(map.get(2)).toBeUndefined(); // 2100 > 2000, expired
            expect(map.get(3)).toBeDefined(); // 2100 < 2600, still valid
        });

        it('should clean up secondary indexes during cleanup', () => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(1000, 500);

            getNowSpy.mockReturnValue(1000);
            map.set(1, {name: 'test1', value: 1}, 'key1'); // expiresAt = 2000
            map.set(2, {name: 'test2', value: 2}, 'key2'); // expiresAt = 2000

            getNowSpy.mockReturnValue(2500); // Both entries expired

            expect(map.getBySecondary('key1')).toBeUndefined();
            expect(map.getBySecondary('key2')).toBeUndefined();
        });
    });

    describe('Resource Management', () => {
        it('should stop cleanup timer on destroy()', () => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(1000, 100);

            const clearIntervalSpy = vi.spyOn(global, 'clearInterval');

            map.set(1, {name: 'test', value: 123});
            map.destroy();

            expect(clearIntervalSpy).toHaveBeenCalled();
            expect(map.size).toBe(0);
        });

        it('should clear all data on destroy()', () => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(1000, 100);

            map.set(1, {name: 'test1', value: 1}, 'key1');
            map.set(2, {name: 'test2', value: 2}, 'key2');

            map.destroy();

            expect(map.size).toBe(0);
            expect(map.get(1)).toBeUndefined();
            expect(map.getBySecondary('key1')).toBeUndefined();
        });
    });

    describe('Edge Cases', () => {
        beforeEach(() => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(1000, 100);
        });

        it('should handle setting value without secondary key after having one', () => {
            const value1 = {name: 'test1', value: 1};
            const value2 = {name: 'test2', value: 2};

            map.set(1, value1, 'key1');
            expect(map.getBySecondary('key1')).toEqual(value1);

            map.set(1, value2);
            expect(map.get(1)).toEqual(value2);
            expect(map.getBySecondary('key1')).toBeUndefined();
        });

        it('should handle multiple entries with no secondary keys', () => {
            map.set(1, {name: 'test1', value: 1});
            map.set(2, {name: 'test2', value: 2});
            map.set(3, {name: 'test3', value: 3});

            expect(map.get(1)).toBeDefined();
            expect(map.get(2)).toBeDefined();
            expect(map.get(3)).toBeDefined();
            expect(map.size).toBe(3);
        });

        it('should handle overwriting secondary key for different primary keys', () => {
            const value1 = {name: 'test1', value: 1};
            const value2 = {name: 'test2', value: 2};

            map.set(1, value1, 'shared-key');
            map.set(2, value2, 'shared-key');

            expect(map.get(1)).toEqual(value1);
            expect(map.getBySecondary('shared-key')).toEqual(value2);
        });
    });

    describe('Custom TTL and Cleanup Intervals', () => {
        beforeEach(() => {
            getNowSpy = vi.spyOn(IndexedExpiringMap.prototype as any, 'getNow');
        });

        it('should use default TTL of 15 minutes when not specified', () => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>();

            const value = {name: 'test', value: 123};

            getNowSpy.mockReturnValue(1000);
            map.set(1, value); // expiresAt = 1000 + 15*60*1000 = 901000

            // Initial value should be retrievable
            expect(map.get(1)).toEqual(value);

            // Just before expiry - should refresh TTL to 900999 + 900000 = 1800999
            getNowSpy.mockReturnValue(900999);
            expect(map.get(1)).toEqual(value);

            // After new expiry
            getNowSpy.mockReturnValue(1801000);
            expect(map.get(1)).toBeUndefined();
        });

        it('should use custom TTL and cleanup interval', () => {
            map = new IndexedExpiringMap<number, { name: string; value: number }, string>(500, 100);

            const value = {name: 'test', value: 123};

            getNowSpy.mockReturnValue(1000);
            map.set(1, value); // expiresAt = 1000 + 500 = 1500

            // Initial value should be retrievable
            expect(map.get(1)).toEqual(value);

            // Just before expiry - should refresh TTL to 1499 + 500 = 1999
            getNowSpy.mockReturnValue(1499);
            expect(map.get(1)).toEqual(value);

            // After new expiry
            getNowSpy.mockReturnValue(2000);
            expect(map.get(1)).toBeUndefined();
        });
    });
});