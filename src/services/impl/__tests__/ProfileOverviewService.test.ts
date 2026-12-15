import {beforeEach, describe, expect, it, vi} from 'vitest';
import {err, ok} from 'neverthrow';
import {DatabaseError} from '../../../types/Errors';
import RedisKeys from '../../../data/RedisKeys';

// The repos are constructed inside ProfileOverviewService (they take only a logger), so they are
// replaced at the module level. These tests are about the community cache in front of them.
const balanceRepo = {
    getBalances: vi.fn(),
    getZenPointDaily: vi.fn(),
};

vi.mock('../repo/UserBalanceRepo', () => ({
    UserBalanceRepo: class {
        getBalances = balanceRepo.getBalances;
        getZenPointDaily = balanceRepo.getZenPointDaily;
    },
}));

const gameDataRepo = {
    getUserStreak: vi.fn(),
    getUserPlaytime: vi.fn(),
};

vi.mock('../repo/UserGameDataRepo', () => ({
    default: class {
        getUserStreak = gameDataRepo.getUserStreak;
        getUserPlaytime = gameDataRepo.getUserPlaytime;
    },
}));

const {default: ProfileOverviewService} = await import('../ProfileOverviewService');

const UID = 7;

const OVERVIEW = {streak: 7, zenPoint: 120, starCore: 45, totalPlaytime: 93};

const streak = (streakCount: number) => ({
    type: 'meditation' as const,
    streakCount,
    lastActivityDate: null,
    claimed: false,
    daysStatus: [0, 0, 0, 0, 0, 0, 0],
});

const mockDatabaseManager = {query: vi.fn()} as any;

const mockLogger: any = {
    clone: vi.fn(() => mockLogger),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
};

/** An in-memory stand-in for the Redis hashes the caches use: one map per key. */
const stores = new Map<string, Map<string, string>>();
const storeOf = (key: string) => {
    let hash = stores.get(key);
    if (!hash) {
        hash = new Map();
        stores.set(key, hash);
    }
    return hash;
};
const store = storeOf(RedisKeys.COMMUNITY.OVERVIEW);
const dailyStore = storeOf(RedisKeys.COMMUNITY.ZENPOINT_DAILY);
const mockRedis = {
    hashes: {
        readField: vi.fn(async (key: string, field: string) => ok(storeOf(key).get(field))),
        addWithTTL: vi.fn(async (key: string, [field, value]: [string, string]) => {
            storeOf(key).set(field, value);
            return ok(true);
        }),
        remove: vi.fn(async (key: string, fields: string[]) => {
            fields.forEach(field => storeOf(key).delete(field));
            return ok(true);
        }),
    },
} as any;

describe('ProfileOverviewService', () => {
    let service: InstanceType<typeof ProfileOverviewService>;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useRealTimers();
        store.clear();
        dailyStore.clear();
        balanceRepo.getZenPointDaily.mockResolvedValue(ok([]));
        service = new ProfileOverviewService(mockDatabaseManager, mockRedis, mockLogger);
        gameDataRepo.getUserStreak.mockResolvedValue(ok(streak(7)));
        balanceRepo.getBalances.mockResolvedValue(ok(new Map([
            ['zenPoint', 120.9],
            ['star', 45],
            ['spirit', 999],
        ])));
        gameDataRepo.getUserPlaytime.mockResolvedValue(ok(93.7));
    });

    describe('getCommunityOverview', () => {
        it('reads the database on a miss, floors the values and caches the result', async () => {
            const res = await service.getCommunityOverview(UID);

            expect(res._unsafeUnwrap()).toEqual(OVERVIEW);
            expect(gameDataRepo.getUserStreak).toHaveBeenCalledWith(UID, 'meditation', mockDatabaseManager);
            expect(balanceRepo.getBalances).toHaveBeenCalledWith(UID, mockDatabaseManager);
            expect(gameDataRepo.getUserPlaytime).toHaveBeenCalledWith(UID, mockDatabaseManager);
            expect(mockRedis.hashes.addWithTTL).toHaveBeenCalledWith(
                RedisKeys.COMMUNITY.OVERVIEW, [String(UID), JSON.stringify(OVERVIEW)], expect.any(Number)
            );
        });

        it('reports zeros for a user with no data yet', async () => {
            gameDataRepo.getUserStreak.mockResolvedValue(ok(streak(0)));
            balanceRepo.getBalances.mockResolvedValue(ok(new Map()));
            gameDataRepo.getUserPlaytime.mockResolvedValue(ok(0));

            const res = await service.getCommunityOverview(UID);

            expect(res._unsafeUnwrap()).toEqual({streak: 0, zenPoint: 0, starCore: 0, totalPlaytime: 0});
        });

        it('serves a hit from the cache without touching the database', async () => {
            store.set(String(UID), JSON.stringify(OVERVIEW));

            const res = await service.getCommunityOverview(UID);

            expect(res._unsafeUnwrap()).toEqual(OVERVIEW);
            expect(gameDataRepo.getUserStreak).not.toHaveBeenCalled();
            expect(balanceRepo.getBalances).not.toHaveBeenCalled();
            expect(gameDataRepo.getUserPlaytime).not.toHaveBeenCalled();
        });

        it('falls back to the database when Redis fails', async () => {
            mockRedis.hashes.readField.mockResolvedValueOnce(err(new DatabaseError('redis down')));

            const res = await service.getCommunityOverview(UID);

            expect(res._unsafeUnwrap()).toEqual(OVERVIEW);
            expect(balanceRepo.getBalances).toHaveBeenCalledTimes(1);
        });

        it('treats a malformed cache entry as a miss', async () => {
            store.set(String(UID), '{"streak":"7"}');

            const res = await service.getCommunityOverview(UID);

            expect(res._unsafeUnwrap()).toEqual(OVERVIEW);
            expect(balanceRepo.getBalances).toHaveBeenCalledTimes(1);
        });

        it('fails when a database read fails and caches nothing', async () => {
            balanceRepo.getBalances.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getCommunityOverview(UID);

            expect(res.isErr()).toBe(true);
            expect(store.has(String(UID))).toBe(false);
        });
    });

    describe('getWeeklyZenPoint', () => {
        const WEEK = ['2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09'];
        const ROWS = [{date: '2026-10-05', zenPoint: 12}, {date: '2026-10-09', zenPoint: 30}];

        beforeEach(() => {
            vi.useFakeTimers({toFake: ['Date']});
            vi.setSystemTime(new Date('2026-10-09T10:00:00Z'));
        });

        it('reads the last 7 UTC days on a miss, fills the empty days with 0 and caches the rows', async () => {
            balanceRepo.getZenPointDaily.mockResolvedValue(ok(ROWS));

            const res = await service.getWeeklyZenPoint(UID);

            expect(res._unsafeUnwrap()).toEqual(WEEK.map(date => ({
                date,
                zenPoint: ROWS.find(row => row.date === date)?.zenPoint ?? 0,
            })));
            expect(balanceRepo.getZenPointDaily).toHaveBeenCalledWith(UID, '2026-10-03', mockDatabaseManager);
            expect(mockRedis.hashes.addWithTTL).toHaveBeenCalledWith(
                RedisKeys.COMMUNITY.ZENPOINT_DAILY, [String(UID), JSON.stringify(ROWS)], expect.any(Number)
            );
        });

        it('reports 7 zeros for a user with no rows, and caches that too', async () => {
            const res = await service.getWeeklyZenPoint(UID);

            expect(res._unsafeUnwrap()).toEqual(WEEK.map(date => ({date, zenPoint: 0})));
            expect(dailyStore.get(String(UID))).toBe('[]');
        });

        it('serves a hit from the cache without touching the database', async () => {
            dailyStore.set(String(UID), JSON.stringify(ROWS));

            const res = await service.getWeeklyZenPoint(UID);

            expect(res._unsafeUnwrap()[6]).toEqual({date: '2026-10-09', zenPoint: 30});
            expect(balanceRepo.getZenPointDaily).not.toHaveBeenCalled();
        });

        it('moves the window of a cached entry when the UTC day rolls over', async () => {
            dailyStore.set(String(UID), JSON.stringify([{date: '2026-10-03', zenPoint: 5}, ...ROWS]));
            vi.setSystemTime(new Date('2026-10-10T00:00:01Z'));

            const week = (await service.getWeeklyZenPoint(UID))._unsafeUnwrap();

            expect(week.map(day => day.date)).toEqual([...WEEK.slice(1), '2026-10-10']);
            expect(week.map(day => day.zenPoint)).toEqual([0, 12, 0, 0, 0, 30, 0]);
            expect(balanceRepo.getZenPointDaily).not.toHaveBeenCalled();
        });

        it('treats a malformed cache entry as a miss', async () => {
            dailyStore.set(String(UID), '[{"date":"today","zenPoint":1}]');
            balanceRepo.getZenPointDaily.mockResolvedValue(ok(ROWS));

            const res = await service.getWeeklyZenPoint(UID);

            expect(res._unsafeUnwrap()[6].zenPoint).toBe(30);
            expect(balanceRepo.getZenPointDaily).toHaveBeenCalledTimes(1);
        });

        it('fails when the database read fails and caches nothing', async () => {
            balanceRepo.getZenPointDaily.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getWeeklyZenPoint(UID);

            expect(res.isErr()).toBe(true);
            expect(dailyStore.has(String(UID))).toBe(false);
        });
    });

    describe('invalidate', () => {
        it('drops the cached daily zen points too', async () => {
            dailyStore.set(String(UID), '[]');

            await service.invalidate(UID);

            expect(dailyStore.has(String(UID))).toBe(false);
        });

        it('drops the cached entry, so the next read goes to the database', async () => {
            store.set(String(UID), JSON.stringify({streak: 1, zenPoint: 1, starCore: 1, totalPlaytime: 1}));

            await service.invalidate(UID);
            const res = await service.getCommunityOverview(UID);

            expect(res._unsafeUnwrap()).toEqual(OVERVIEW);
            expect(balanceRepo.getBalances).toHaveBeenCalledTimes(1);
        });

        it('never fails when Redis fails', async () => {
            mockRedis.hashes.remove.mockResolvedValueOnce(err(new DatabaseError('redis down')));

            await expect(service.invalidate(UID)).resolves.toBeUndefined();
        });
    });
});
