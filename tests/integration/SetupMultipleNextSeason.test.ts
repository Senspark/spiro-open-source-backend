// File test này đc dùng để tạo nhanh nhiều config cho các season tiếp theo trong database
// dựa vào season hiện tại sẽ tạo tiếp số lượng config season yêu cầu
import {describe, it, beforeAll, afterAll} from 'vitest';
import {servicesInitialize, servicesShutdown} from '../../src/services/ServicesInitializer';
import RankingService from '../../src/services/impl/RankingService';

let rankingService: RankingService;
// file test: SetupMultipleNextSeason.test.ts
describe('RankingService SetupMultipleSeasonConfig Integration', () => {
    beforeAll(async () => {
        const init = await servicesInitialize();
        if (init.isErr()) {
            throw new Error('Failed to initialize services: ' + init.error.message);
        }
        rankingService = init.value.rankingService as RankingService;
    }, 60_000);

    afterAll(async () => {
        try {
            servicesShutdown();
        } catch (_) {
            // ignore
        }
    });

    // Tạo thêm x mùa tiếp theo cho bảng rank_config
    it('should call setupMultipleSeasonConfig successfully', async () => {
        // Number of seasons to set up (using a small value for testing)
        const numberOfSeasons = 10;

        // Bypass TypeScript's private method restriction using type assertion
        await (rankingService as any).setupMultipleSeasonConfig(numberOfSeasons);
    });
});
