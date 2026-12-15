import {describe, it, expect, beforeAll, afterAll} from 'vitest';

import {servicesInitialize, servicesShutdown} from '../../src/services/ServicesInitializer';

// Placeholder user data. The maintainer can update uid/userName/starCore later.
const user = {
    uid: 9,
    userName: 'evoker',
    starCore: 14334909,
};

let rankingService: import('../../src/services/IRankingService').default;

describe('RankingService Integration', () => {
    beforeAll(async () => {
        const init = await servicesInitialize();
        if (init.isErr()) {
            throw new Error('Failed to initialize services: ' + init.error.message);
        }
        rankingService = init.value.rankingService;
    }, 60_000);

    afterAll(async () => {
        try {
            await servicesShutdown();
        } catch (_) {
            // ignore
        }
    });

    it('updateRanking should succeed with placeholder user data', async () => {
        const res = await rankingService.updateRanking(user.uid, user.userName, user.starCore);
        expect(res.isOk()).toBe(true);
        if (res.isOk()) {
            expect(res.value).toBe(true);
        }
    });

    it('getLeaderboard should return structure with rankingList, myData, and currentSeason', async () => {
        const res = await rankingService.getLeaderboard(user.uid);
        expect(res.isOk()).toBe(true);
        if (res.isOk()) {
            const lb = res.value;
            expect(Array.isArray(lb.rankingList)).toBe(true);
            expect(lb).toHaveProperty('myData');
            expect(lb.myData).toHaveProperty('starCore');
            expect(lb.myData).toHaveProperty('rank');
            // Values are non-negative numbers
            expect(typeof lb.myData.starCore).toBe('number');
            expect(typeof lb.myData.rank).toBe('number');
            expect(lb.myData.starCore).toBeGreaterThanOrEqual(0);
            expect(lb.myData.rank).toBeGreaterThanOrEqual(0);
            // Check currentSeason field exists
            expect(lb).toHaveProperty('currentSeason');
            // currentSeason can be null or an object with season info
            if (lb.currentSeason !== null) {
                expect(lb.currentSeason).toHaveProperty('season');
                expect(lb.currentSeason).toHaveProperty('startDate');
                expect(lb.currentSeason).toHaveProperty('endDate');
                expect(lb.currentSeason).toHaveProperty('isStarted');
            }
        }
    });
});
