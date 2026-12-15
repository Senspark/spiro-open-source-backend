import {beforeEach, describe, expect, it, vi} from 'vitest';
import {err, ok} from 'neverthrow';
import {DatabaseError} from '../../../types/Errors';
import RedisKeys from '../../../data/RedisKeys';

// UserAchievementRepo is constructed inside AchievementService (it takes only a logger), so it
// is replaced at the module level. These tests are about the community cache in front of it.
const achievementRepo = {
    getAchievement: vi.fn(),
    pushAchievement: vi.fn(),
};

vi.mock('../repo/UserAchievementRepo', () => ({
    default: class {
        getAchievement = achievementRepo.getAchievement;
        pushAchievement = achievementRepo.pushAchievement;
    },
}));

const {default: AchievementService} = await import('../AchievementService');

const UID = 7;

const ACHIEVEMENT = {
    personalBests: [{type: 'MeditationRecord', count: 12, maxCount: 15, date: '2026-09-20', isNew: false, lastCountDate: '2026-09-01'}],
    rewards: [{type: 'FirstSession', count: 1, date: '2026-09-01', isNew: false, progress: 1, isClaimed: true, lastCountDate: '2026-09-01'}],
};

const mockDatabaseManager = {query: vi.fn()} as any;

const mockLogger: any = {
    clone: vi.fn(() => mockLogger),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
};

/** An in-memory stand-in for the one Redis hash the cache uses. */
const store = new Map<string, string>();
const mockRedis = {
    hashes: {
        readField: vi.fn(async (_key: string, field: string) => ok(store.get(field))),
        addWithTTL: vi.fn(async (_key: string, [field, value]: [string, string]) => {
            store.set(field, value);
            return ok(true);
        }),
        remove: vi.fn(async (_key: string, fields: string[]) => {
            fields.forEach(field => store.delete(field));
            return ok(true);
        }),
    },
} as any;

describe('AchievementService', () => {
    let service: InstanceType<typeof AchievementService>;

    beforeEach(() => {
        vi.clearAllMocks();
        store.clear();
        service = new AchievementService(mockDatabaseManager, mockRedis, mockLogger);
        achievementRepo.getAchievement.mockResolvedValue(ok(ACHIEVEMENT));
        achievementRepo.pushAchievement.mockResolvedValue(ok(true));
    });

    describe('getCommunityAchievement', () => {
        it('reads the database on a miss and caches the result', async () => {
            const res = await service.getCommunityAchievement(UID);

            expect(res._unsafeUnwrap()).toEqual(ACHIEVEMENT);
            expect(achievementRepo.getAchievement).toHaveBeenCalledWith(mockDatabaseManager, UID);
            expect(mockRedis.hashes.addWithTTL).toHaveBeenCalledWith(
                RedisKeys.ACHIEVEMENT.COMMUNITY, [String(UID), JSON.stringify(ACHIEVEMENT)], expect.any(Number)
            );
        });

        it('serves a hit from the cache without touching the database', async () => {
            store.set(String(UID), JSON.stringify(ACHIEVEMENT));

            const res = await service.getCommunityAchievement(UID);

            expect(res._unsafeUnwrap()).toEqual(ACHIEVEMENT);
            expect(achievementRepo.getAchievement).not.toHaveBeenCalled();
        });

        it('caches a user with no achievement, so the next read skips the database', async () => {
            achievementRepo.getAchievement.mockResolvedValue(ok(null));

            expect((await service.getCommunityAchievement(UID))._unsafeUnwrap()).toBeNull();
            expect((await service.getCommunityAchievement(UID))._unsafeUnwrap()).toBeNull();
            expect(achievementRepo.getAchievement).toHaveBeenCalledTimes(1);
        });

        it('falls back to the database when Redis fails', async () => {
            mockRedis.hashes.readField.mockResolvedValueOnce(err(new DatabaseError('redis down')));

            const res = await service.getCommunityAchievement(UID);

            expect(res._unsafeUnwrap()).toEqual(ACHIEVEMENT);
            expect(achievementRepo.getAchievement).toHaveBeenCalledTimes(1);
        });

        it('treats a malformed cache entry as a miss', async () => {
            store.set(String(UID), '{"oops":true}');

            const res = await service.getCommunityAchievement(UID);

            expect(res._unsafeUnwrap()).toEqual(ACHIEVEMENT);
            expect(achievementRepo.getAchievement).toHaveBeenCalledTimes(1);
        });

        it('fails when the database read fails and caches nothing', async () => {
            achievementRepo.getAchievement.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getCommunityAchievement(UID);

            expect(res.isErr()).toBe(true);
            expect(store.has(String(UID))).toBe(false);
        });
    });

    describe('getAchievement', () => {
        it('always reads the database, ignoring the cache', async () => {
            store.set(String(UID), JSON.stringify({personalBests: [], rewards: []}));

            const res = await service.getAchievement(UID);

            expect(res._unsafeUnwrap()).toEqual(ACHIEVEMENT);
            expect(mockRedis.hashes.readField).not.toHaveBeenCalled();
        });
    });

    describe('pushAchievement', () => {
        it('overrides the cached entry with the full state re-read after the push', async () => {
            store.set(String(UID), JSON.stringify({personalBests: [], rewards: []}));
            const delta = {personalBests: [ACHIEVEMENT.personalBests[0]], rewards: []};

            const res = await service.pushAchievement(UID, delta);

            expect(res._unsafeUnwrap()).toBe(true);
            expect(achievementRepo.pushAchievement).toHaveBeenCalledWith(mockDatabaseManager, UID, delta);
            // The full state, not the delta payload.
            expect(JSON.parse(store.get(String(UID))!)).toEqual(ACHIEVEMENT);
        });

        it('drops the cached entry when the reload after the push fails', async () => {
            store.set(String(UID), JSON.stringify(ACHIEVEMENT));
            achievementRepo.getAchievement.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.pushAchievement(UID, ACHIEVEMENT);

            expect(res._unsafeUnwrap()).toBe(true);
            expect(store.has(String(UID))).toBe(false);
        });

        it('leaves the cache alone when the push itself fails', async () => {
            store.set(String(UID), JSON.stringify(ACHIEVEMENT));
            achievementRepo.pushAchievement.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.pushAchievement(UID, ACHIEVEMENT);

            expect(res.isErr()).toBe(true);
            expect(achievementRepo.getAchievement).not.toHaveBeenCalled();
            expect(mockRedis.hashes.addWithTTL).not.toHaveBeenCalled();
        });
    });
});
