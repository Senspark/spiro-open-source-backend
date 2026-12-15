import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {err, ok} from 'neverthrow';
import {DatabaseError} from '../../../types/Errors';
import RedisKeys from '../../../data/RedisKeys';

// The repo is constructed inside UserBenefitService (it takes only a logger), so it is replaced
// at the module level. These tests are about the community cache in front of it.
const benefitRepo = {
    getBenefitSources: vi.fn(),
};

vi.mock('../repo/UserBenefitRepo', () => ({
    default: class {
        getBenefitSources = benefitRepo.getBenefitSources;
    },
}));

const {default: UserBenefitService} = await import('../UserBenefitService');

const UID = 7;
const ONE_HOUR_SECONDS = 60 * 60;
const NOW = new Date('2026-09-25T10:00:00.000Z');

const sources = (over: Partial<{hasSubscription: boolean; hasPremium: boolean; premiumExpiresAt: Date | null}> = {}) => ({
    hasSubscription: false,
    hasPremium: false,
    premiumExpiresAt: null,
    ...over,
});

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

describe('UserBenefitService', () => {
    let service: InstanceType<typeof UserBenefitService>;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        store.clear();
        service = new UserBenefitService(mockDatabaseManager, mockRedis, mockLogger);
        benefitRepo.getBenefitSources.mockResolvedValue(ok(sources()));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    describe('getCommunityHaveBenefit', () => {
        it('has the benefit with a pending or active subscription only', async () => {
            benefitRepo.getBenefitSources.mockResolvedValue(ok(sources({hasSubscription: true})));

            const res = await service.getCommunityHaveBenefit(UID);

            expect(res._unsafeUnwrap()).toBe(true);
            expect(benefitRepo.getBenefitSources).toHaveBeenCalledWith(UID, mockDatabaseManager);
            expect(mockRedis.hashes.addWithTTL).toHaveBeenCalledWith(
                RedisKeys.COMMUNITY.HAVE_BENEFIT, [String(UID), '1'], ONE_HOUR_SECONDS
            );
        });

        it('has the benefit with a premium grant only', async () => {
            benefitRepo.getBenefitSources.mockResolvedValue(ok(sources({hasPremium: true})));

            const res = await service.getCommunityHaveBenefit(UID);

            expect(res._unsafeUnwrap()).toBe(true);
        });

        it('has no benefit with neither, and caches that too', async () => {
            const res = await service.getCommunityHaveBenefit(UID);

            expect(res._unsafeUnwrap()).toBe(false);
            expect(mockRedis.hashes.addWithTTL).toHaveBeenCalledWith(
                RedisKeys.COMMUNITY.HAVE_BENEFIT, [String(UID), '0'], ONE_HOUR_SECONDS
            );
        });

        it('never caches a premium-only benefit past the grant expiry', async () => {
            const premiumExpiresAt = new Date(NOW.getTime() + 90 * 1000);
            benefitRepo.getBenefitSources.mockResolvedValue(ok(sources({hasPremium: true, premiumExpiresAt})));

            await service.getCommunityHaveBenefit(UID);

            expect(mockRedis.hashes.addWithTTL).toHaveBeenCalledWith(
                RedisKeys.COMMUNITY.HAVE_BENEFIT, [String(UID), '1'], 90
            );
        });

        it('keeps the full TTL when a subscription backs the benefit as well', async () => {
            const premiumExpiresAt = new Date(NOW.getTime() + 90 * 1000);
            benefitRepo.getBenefitSources.mockResolvedValue(ok(sources({hasSubscription: true, hasPremium: true, premiumExpiresAt})));

            await service.getCommunityHaveBenefit(UID);

            expect(mockRedis.hashes.addWithTTL).toHaveBeenCalledWith(
                RedisKeys.COMMUNITY.HAVE_BENEFIT, [String(UID), '1'], ONE_HOUR_SECONDS
            );
        });

        it('serves a hit from the cache without touching the database', async () => {
            store.set(String(UID), '1');

            const res = await service.getCommunityHaveBenefit(UID);

            expect(res._unsafeUnwrap()).toBe(true);
            expect(benefitRepo.getBenefitSources).not.toHaveBeenCalled();
        });

        it('serves a cached "no benefit" without touching the database', async () => {
            store.set(String(UID), '0');

            const res = await service.getCommunityHaveBenefit(UID);

            expect(res._unsafeUnwrap()).toBe(false);
            expect(benefitRepo.getBenefitSources).not.toHaveBeenCalled();
        });

        it('treats a malformed entry as a miss', async () => {
            store.set(String(UID), 'yes');
            benefitRepo.getBenefitSources.mockResolvedValue(ok(sources({hasSubscription: true})));

            const res = await service.getCommunityHaveBenefit(UID);

            expect(res._unsafeUnwrap()).toBe(true);
            expect(benefitRepo.getBenefitSources).toHaveBeenCalled();
        });

        it('falls back to the database when Redis fails', async () => {
            mockRedis.hashes.readField.mockResolvedValueOnce(err(new DatabaseError('redis down')));
            benefitRepo.getBenefitSources.mockResolvedValue(ok(sources({hasPremium: true})));

            const res = await service.getCommunityHaveBenefit(UID);

            expect(res._unsafeUnwrap()).toBe(true);
        });

        it('fails when the database fails, and caches nothing', async () => {
            benefitRepo.getBenefitSources.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getCommunityHaveBenefit(UID);

            expect(res.isErr()).toBe(true);
            expect(mockRedis.hashes.addWithTTL).not.toHaveBeenCalled();
        });
    });

    describe('invalidate', () => {
        it('drops the cached entry so the next read goes to the database', async () => {
            store.set(String(UID), '1');

            await service.invalidate(UID);
            const res = await service.getCommunityHaveBenefit(UID);

            expect(mockRedis.hashes.remove).toHaveBeenCalledWith(RedisKeys.COMMUNITY.HAVE_BENEFIT, [String(UID)]);
            expect(res._unsafeUnwrap()).toBe(false);
            expect(benefitRepo.getBenefitSources).toHaveBeenCalled();
        });

        it('never fails when Redis fails', async () => {
            mockRedis.hashes.remove.mockResolvedValueOnce(err(new DatabaseError('redis down')));

            await expect(service.invalidate(UID)).resolves.toBeUndefined();
        });
    });
});
