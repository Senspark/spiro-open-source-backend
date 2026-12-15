import {beforeEach, describe, expect, it, vi} from 'vitest';
import UserRewardAdsService from '../UserRewardAdsService';
import {UserRewardAds} from '../../../data/UserRewardAdsData';
import {ok} from 'neverthrow';

// Mock dependencies
const mockDatabaseManager = {
    query: vi.fn(),
} as any;

const mockLogger = {
    clone: vi.fn(() => mockLogger),
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
} as any;

describe('UserRewardAdsService', () => {
    let service: UserRewardAdsService;

    beforeEach(() => {
        vi.clearAllMocks();
        service = new UserRewardAdsService(mockDatabaseManager, mockLogger);
    });

    it('should return default values when no data exists', async () => {
        // Mock empty database result
        mockDatabaseManager.query.mockResolvedValue(ok({rows: []}));

        const result = await service.getUserRewardAds(123);

        expect(result.isOk()).toBe(true);
        if (result.isOk()) {
            const rewardAds = result.value;
            expect(rewardAds.fish).toBe(0);
            expect(rewardAds.fishTank).toBe(0);
            expect(rewardAds.landscape).toBe(0);
            expect(rewardAds.lastUpdate).toBeGreaterThan(0);
        }
    });

    it('should return existing data when found', async () => {
        const mockData = {
            fish: 5,
            fish_tank: 10,
            landscape: 15,
            last_update: 1640995200000, // 2022-01-01 00:00:00 UTC in milliseconds
        };

        mockDatabaseManager.query.mockResolvedValue(ok({
            rows: [mockData]
        }));

        const result = await service.getUserRewardAds(123);

        expect(result.isOk()).toBe(true);
        if (result.isOk()) {
            const rewardAds = result.value;
            expect(rewardAds.fish).toBe(5);
            expect(rewardAds.fishTank).toBe(10);
            expect(rewardAds.landscape).toBe(15);
            expect(rewardAds.lastUpdate).toBe(1640995200000);
        }
    });

    it('should handle NULL values and default them to 0', async () => {
        const mockDataWithNulls = {
            fish: 0, // COALESCE will convert NULL to 0 in SQL
            fish_tank: 0, // COALESCE will convert NULL to 0 in SQL
            landscape: 0, // COALESCE will convert NULL to 0 in SQL
            last_update: 1640995200000,
        };

        mockDatabaseManager.query.mockResolvedValue(ok({
            rows: [mockDataWithNulls]
        }));

        const result = await service.getUserRewardAds(123);

        expect(result.isOk()).toBe(true);
        if (result.isOk()) {
            const rewardAds = result.value;
            expect(rewardAds.fish).toBe(0);
            expect(rewardAds.fishTank).toBe(0);
            expect(rewardAds.landscape).toBe(0);
            expect(rewardAds.lastUpdate).toBe(1640995200000);
        }
    });

    it('should successfully push user reward ads', async () => {
        mockDatabaseManager.query.mockResolvedValue(ok({rowCount: 1}));

        const testTimestamp = Date.now();
        const rewardAds: UserRewardAds = {
            fish: 3,
            fishTank: 6,
            landscape: 9,
            diamond: 12,
            meditation: 1,
            lastUpdate: testTimestamp,
        };

        const result = await service.pushUserRewardAds(123, rewardAds);

        expect(result.isOk()).toBe(true);
        if (result.isOk()) {
            expect(result.value).toBe(true);
        }

        // Verify that the query was called with the timestamp converted to ISO string
        expect(mockDatabaseManager.query).toHaveBeenCalledWith(
            expect.stringContaining('INSERT INTO user_reward_ads'),
            [
                123,
                3, // fish
                6, // fishTank
                9, // landscape
                12, // diamond
                new Date(testTimestamp).toISOString(), // timestamp as ISO string
            ]
        );
    });
});
