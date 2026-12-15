import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import {RankingList, RankingListWithUid, UserRankingInfo} from "../../data/RankingData";
import RedisKeys from "../../data/RedisKeys";
import IAvatarService from "../IAvatarService";

const rankingCacheTTLTest = 60 * 2; // 2 minutes
const rankingCacheTTLProd = 60 * 5; // 5 minutes

export default class RankingCache {
    private readonly redis: IRedisDatabase;
    private readonly logger: ILogger;
    private readonly cacheTTL = rankingCacheTTLProd;
    private readonly avatarService: IAvatarService;

    constructor(redis: IRedisDatabase, isProd: boolean, logger: ILogger, avatarService: IAvatarService) {
        this.redis = redis;
        this.logger = logger.clone("[RankingCache]");
        this.cacheTTL = isProd ? rankingCacheTTLProd : rankingCacheTTLTest;
        this.avatarService = avatarService;
    }

    /**
     * Get cached leaderboard data
     * @returns Leaderboard data or null if not cached
     */
    async getLeaderboard(): Promise<RankingList[] | null> {
        try {
            const result = await this.redis.fields.get(RedisKeys.RANKING.LEADERBOARD);
            if (result.isErr()) {
                this.logger.error(`Failed to get leaderboard from cache: ${result.error.message}`);
                return null;
            }

            const data = result.value;
            if (!data) {
                return null;
            }

            return JSON.parse(data) as RankingList[];
        } catch (e) {
            this.logger.error(`Error parsing cached leaderboard: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /**
     * Set leaderboard data in cache
     * @param data Leaderboard data to cache. uid is only used to resolve the avatar
     * and is not persisted in the cached payload.
     */
    async setLeaderboard(data: RankingListWithUid[]): Promise<boolean> {
        try {
            const enrichedData: RankingList[] = await Promise.all(
                data.map(async ({uid, ...rest}) => ({
                    ...rest,
                    avatar: await this.avatarService.getCachedAvatar(uid),
                }))
            );
            const jsonData = JSON.stringify(enrichedData);
            const result = await this.redis.fields.setWithTTL(RedisKeys.RANKING.LEADERBOARD, jsonData, this.cacheTTL);
            if (result.isErr()) {
                this.logger.error(`Failed to cache leaderboard: ${result.error.message}`);
                return false
            }
            this.logger.info(`Leaderboard cached successfully with TTL ${this.cacheTTL}s`);
            return result.value;
        } catch (e) {
            this.logger.error(`Error caching leaderboard: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Get user's StarCore value from cache
     * @param uid User ID
     * @returns User's StarCore value or null if not cached
     */
    async getUserRanking(uid: number): Promise<UserRankingInfo | null> {
        try {
            const uidStr = uid.toString();
            const result = await this.redis.hashes.readField(RedisKeys.RANKING.USER_RANKING, uidStr);

            if (result.isErr()) {
                this.logger.error(`Failed to get user StarCore from cache for uid ${uid}: ${result.error.message}`);
                return null;
            }

            const data = result.value;
            if (!data) {
                return null;
            }
            return JSON.parse(data) as UserRankingInfo;
        } catch (e) {
            this.logger.error(`Error parsing cached StarCore value for uid ${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /**
     * Set user's StarCore value in cache
     * @param uid User ID
     * @param value StarCore value
     */
    async setUserRanking(uid: number, value: UserRankingInfo): Promise<boolean> {
        try {
            const uidStr = uid.toString();
            const valueStr = JSON.stringify(value)

            const result = await this.redis.hashes.addWithTTL(RedisKeys.RANKING.USER_RANKING, [uidStr, valueStr], this.cacheTTL);
            if (result.isErr()) {
                this.logger.error(`Failed to cache StarCore for uid ${uid}: ${result.error.message}`);
                return false;
            }
            this.logger.info(`StarCore cached for uid ${uid} with value ${value} and TTL ${this.cacheTTL}s`);
            return result.value;
        } catch (e) {
            this.logger.error(`Error caching StarCore for uid ${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Get cached leaderboard of a specific (ended) season
     * @param season Season number
     * @returns Leaderboard data or null if not cached
     */
    async getLeaderboardBySeason(season: number): Promise<RankingList[] | null> {
        try {
            const result = await this.redis.fields.get(RedisKeys.RANKING.LEADERBOARD_SEASON + season);
            if (result.isErr()) {
                this.logger.error(`Failed to get leaderboard of season ${season} from cache: ${result.error.message}`);
                return null;
            }

            const data = result.value;
            if (!data) {
                return null;
            }

            return JSON.parse(data) as RankingList[];
        } catch (e) {
            this.logger.error(`Error parsing cached leaderboard of season ${season}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /**
     * Set leaderboard of a specific (ended) season in cache
     * @param season Season number
     * @param data Leaderboard data to cache. uid is only used to resolve the avatar
     * and is not persisted in the cached payload.
     */
    async setLeaderboardBySeason(season: number, data: RankingListWithUid[]): Promise<boolean> {
        try {
            const enrichedData: RankingList[] = await Promise.all(
                data.map(async ({uid, ...rest}) => ({
                    ...rest,
                    avatar: await this.avatarService.getCachedAvatar(uid),
                }))
            );
            const jsonData = JSON.stringify(enrichedData);
            const result = await this.redis.fields.setWithTTL(RedisKeys.RANKING.LEADERBOARD_SEASON + season, jsonData, this.cacheTTL);
            if (result.isErr()) {
                this.logger.error(`Failed to cache leaderboard of season ${season}: ${result.error.message}`);
                return false
            }
            this.logger.info(`Leaderboard of season ${season} cached successfully with TTL ${this.cacheTTL}s`);
            return result.value;
        } catch (e) {
            this.logger.error(`Error caching leaderboard of season ${season}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Get user's ranking of a specific (ended) season from cache
     * @param season Season number
     * @param uid User ID
     * @returns User's ranking info or null if not cached
     */
    async getUserRankingBySeason(season: number, uid: number): Promise<UserRankingInfo | null> {
        try {
            const uidStr = uid.toString();
            const result = await this.redis.hashes.readField(RedisKeys.RANKING.USER_RANKING_SEASON + season, uidStr);

            if (result.isErr()) {
                this.logger.error(`Failed to get user ranking of season ${season} from cache for uid ${uid}: ${result.error.message}`);
                return null;
            }

            const data = result.value;
            if (!data) {
                return null;
            }
            return JSON.parse(data) as UserRankingInfo;
        } catch (e) {
            this.logger.error(`Error parsing cached ranking of season ${season} for uid ${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /**
     * Set user's ranking of a specific (ended) season in cache
     * @param season Season number
     * @param uid User ID
     * @param value UserRankingInfo value
     */
    async setUserRankingBySeason(season: number, uid: number, value: UserRankingInfo): Promise<boolean> {
        try {
            const uidStr = uid.toString();
            const valueStr = JSON.stringify(value)

            const result = await this.redis.hashes.addWithTTL(RedisKeys.RANKING.USER_RANKING_SEASON + season, [uidStr, valueStr], this.cacheTTL);
            if (result.isErr()) {
                this.logger.error(`Failed to cache ranking of season ${season} for uid ${uid}: ${result.error.message}`);
                return false;
            }
            this.logger.info(`Ranking of season ${season} cached for uid ${uid} with value ${JSON.stringify(value)} and TTL ${this.cacheTTL}s`);
            return result.value;
        } catch (e) {
            this.logger.error(`Error caching ranking of season ${season} for uid ${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Clear all cached ranking data
     */
    async clearCache(): Promise<void> {
        const leaderboardResult = await this.redis.fields.del(RedisKeys.RANKING.LEADERBOARD);
        if (leaderboardResult.isErr()) {
            this.logger.error(`Failed to clear leaderboard cache: ${leaderboardResult.error.message}`);
        }

        const userRankingResult = await this.redis.fields.del(RedisKeys.RANKING.USER_RANKING);
        if (userRankingResult.isErr()) {
            this.logger.error(`Failed to clear user ranking cache cache: ${userRankingResult.error.message}`);
        }

        this.logger.info("Ranking cache cleared successfully");
    }

    /**
     * Get cached lifetime leaderboard data
     * @returns Lifetime Leaderboard data or null if not cached
     */
    async getLeaderboardLifetime(): Promise<RankingList[] | null> {
        try {
            const result = await this.redis.fields.get(RedisKeys.RANKING.LEADERBOARD_LIFETIME);
            if (result.isErr()) {
                this.logger.error(`Failed to get lifetime leaderboard from cache: ${result.error.message}`);
                return null;
            }

            const data = result.value;
            if (!data) {
                return null;
            }

            return JSON.parse(data) as RankingList[];
        } catch (e) {
            this.logger.error(`Error parsing cached lifetime leaderboard: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /**
     * Set lifetime leaderboard data in cache
     * @param data Lifetime Leaderboard data to cache. uid is only used to resolve the
     * avatar and is not persisted in the cached payload.
     */
    async setLeaderboardLifetime(data: RankingListWithUid[]): Promise<boolean> {
        try {
            const enrichedData: RankingList[] = await Promise.all(
                data.map(async ({uid, ...rest}) => ({
                    ...rest,
                    avatar: await this.avatarService.getCachedAvatar(uid),
                }))
            );
            const jsonData = JSON.stringify(enrichedData);
            const result = await this.redis.fields.setWithTTL(RedisKeys.RANKING.LEADERBOARD_LIFETIME, jsonData, this.cacheTTL);
            if (result.isErr()) {
                this.logger.error(`Failed to cache lifetime leaderboard: ${result.error.message}`);
                return false
            }
            this.logger.info(`Lifetime leaderboard cached successfully with TTL ${this.cacheTTL}s`);
            return result.value;
        } catch (e) {
            this.logger.error(`Error caching lifetime leaderboard: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Get user's lifetime ranking from cache
     * @param uid User ID
     * @returns User's lifetime ranking info or null if not cached
     */
    async getUserRankingLifetime(uid: number): Promise<UserRankingInfo | null> {
        try {
            const uidStr = uid.toString();
            const result = await this.redis.hashes.readField(RedisKeys.RANKING.USER_RANKING_LIFETIME, uidStr);

            if (result.isErr()) {
                this.logger.error(`Failed to get user lifetime ranking from cache for uid ${uid}: ${result.error.message}`);
                return null;
            }

            const data = result.value;
            if (!data) {
                return null;
            }
            return JSON.parse(data) as UserRankingInfo;
        } catch (e) {
            this.logger.error(`Error parsing cached lifetime ranking value for uid ${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /**
     * Set user's lifetime ranking in cache
     * @param uid User ID
     * @param value UserRankingInfo value
     */
    async setUserRankingLifetime(uid: number, value: UserRankingInfo): Promise<boolean> {
        try {
            const uidStr = uid.toString();
            const valueStr = JSON.stringify(value)

            const result = await this.redis.hashes.addWithTTL(RedisKeys.RANKING.USER_RANKING_LIFETIME, [uidStr, valueStr], this.cacheTTL);
            if (result.isErr()) {
                this.logger.error(`Failed to cache lifetime ranking for uid ${uid}: ${result.error.message}`);
                return false;
            }
            this.logger.info(`Lifetime ranking cached for uid ${uid} with value ${JSON.stringify(value)} and TTL ${this.cacheTTL}s`);
            return result.value;
        } catch (e) {
            this.logger.error(`Error caching lifetime ranking for uid ${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }
}
