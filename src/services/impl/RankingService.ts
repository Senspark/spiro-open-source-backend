import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {ApiError, InitializationError, ServerError} from "../../types/Errors";
import UserRankingRepo from "./repo/UserRankingRepo";
import {Leaderboard, LeaderboardLifetime, RankingList, UserRankingInfo} from "../../data/RankingData";
import IRankingService from "../IRankingService";
import RankingHelper from "./RankingHelper";
import IRedisDatabase from "../IRedisDatabase";
import RankingCache from "./RankingCache";
import IAvatarService from "../IAvatarService";

// Tạm hardcode ở đây, sau sẽ thêm vào game config
const LIMIT_RANKING = 200;
// Cache TTL in seconds (5 minutes)
const CACHE_TTL = 300;

export default class RankingService implements IRankingService {
    private readonly logger: ILogger;
    private readonly databaseAccess: UserRankingRepo;
    private isInitialized = false;
    private readonly helper: RankingHelper;
    private readonly cache: RankingCache;


    constructor(
        databaseManager: IDatabaseManager,
        redis: IRedisDatabase,
        isProd: boolean,
        logger: ILogger,
        avatarService: IAvatarService,
    ) {
        this.logger = logger.clone("[RankingService]");
        this.databaseAccess = new UserRankingRepo(databaseManager, logger);
        this.helper = new RankingHelper(logger);
        this.cache = new RankingCache(redis, isProd, logger, avatarService);
    }

    async initialize(): Promise<boolean> {
        try {
            if (this.isInitialized) {
                this.logger.warn("RankingService is already initialized");
                return true;
            }
            const success = await this.reloadConfig();
            if (!success) {
                this.logger.error("Failed to initialize RankingService");
                return false;
            }
            this.isInitialized = true;
            this.logger.info("RankingService initialized");
            return true;
        } catch (e) {
            this.logger.error(`RankingService initialization failed: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Update điểm starcore ranking cho user này
     * Đồng thời trước khi update sẽ kiểm tra để đóng hoặc mở mùa mới cho phù hợp
     * @param uid
     * @param userName
     * @param starCore
     */
    async updateRanking(uid: number, userName: string, starCore: number): Promise<Result<boolean, ApiError>> {
        if (!this.isInitialized) {
            return err(new InitializationError("RankingService is not initialized"));
        }
        // Lifetime ranking luôn được update, không phụ thuộc vào mùa đang mở hay đã kết thúc
        const lifetimeResult = await this.databaseAccess.updateRankingLifetime(uid, userName, starCore);
        if (lifetimeResult.isErr()) {
            this.logger.error('Failed to update lifetime ranking: ' + lifetimeResult.error.message);
            return err(lifetimeResult.error);
        }

        //Đảm bảo mùa hiện tại đang mở
        if (!this.helper.isSeasonStarted()) {
            // Mùa đang đóng, kiểm tra xem hiện tại có mở đc chưa
            const canStart = this.helper.isCanStartNewSeason();
            if (canStart.isErr()) {
                this.logger.error("Failed to check can start new season: " + canStart.error.message);
                return err(canStart.error);
            }
            // Chưa thể mở mùa mới
            if (!canStart.value) {
                this.logger.warn("Season is not started, cannot update ranking");
                return ok(true);
            }
            // Có thể mở mùa mới đc rồi, lấy season id rồi mở
            const seasonId = this.helper.getCurrentSeason();
            const startResult = await this.databaseAccess.startNewSeason(seasonId);
            if (startResult.isErr()) {
                this.logger.error("Failed to start new season: " + startResult.error.message);
                return err(startResult.error);
            }
            // Mở mùa mới thành công
            this.helper.setSeasonStarted();
            this.logger.info("Season is not started, but now started new season successfully");
        }

        // Mùa đang diễn ra, check xem tại thời điểm này đã hết mùa chưa
        const resultE = this.helper.isCurrentSeasonEnded();
        if (resultE.isErr()) {
            return err(resultE.error);
        }
        const isEndSeason = resultE.value;
        // Kết thúc mùa này tại đây và setup cho mùa mới
        // request này và các request sau sẽ ko cộng vô rank nữa cho đến khi mùa mới bắt đầu
        if (isEndSeason) {
            const seasonId = this.helper.getCurrentSeason();
            const endResult = await this.databaseAccess.endCurrentSeason(seasonId);
            if (endResult.isErr()) {
                this.logger.error("Failed to end current season: " + endResult.error.message);
                return err(endResult.error);
            }
            // Reload lại config để chuẩn bị cho mùa mới
            const success = await this.reloadConfig();
            if (!success) {
                this.logger.error("Failed to reload ranking config after ending current season");
                // Unexpect error
                return err(new ServerError())
            }
            this.helper.setSeasonEnded();

            return ok(true);
        }
        // Update ranking in DB
        const result = await this.databaseAccess.updateRanking(uid, userName, starCore, this.helper.getCurrentSeason());
        if (result.isErr()) {
            this.logger.error('Failed to update ranking: ' + result.error.message);
            return err(result.error);
        }

        this.logger.info(`Update ranking success for user ${uid} with starCore ${starCore} (seasonal and lifetime)`);
        return ok(true);
    }

    /**
     * Get leaderboard thì ko cần check mùa mới để bắt đầu
     * User đầu tiên update ranking sẽ bắt đầu mùa mới
     * @param uid
     */
    async getLeaderboard(uid: number): Promise<Result<Leaderboard, ApiError>> {
        if (!this.isInitialized) {
            return err(new InitializationError("RankingService is not initialized"));
        }

        // Get current season information
        const currentSeason = this.helper.getCurrentSeasonData();

        // Chỉ cho phép get leaderboard nếu mùa đang mở và chưa hết thời gian của mùa
        // Nếu mùa đã kết thúc / chưa bắt đầu thì trả về data của mùa trước (nếu có), currentSeason giữ nguyên để client biết mùa đã đóng
        if (!this.helper.isAllowGetLeaderboard()) {
            const lastEndedSeason = this.helper.getLastEndedSeason();
            if (lastEndedSeason !== null) {
                const previousRankingList = await this.getRankingListBySeason(lastEndedSeason);
                if (previousRankingList.isOk() && previousRankingList.value.length > 0) {
                    const myPreviousR = await this.getUserRankingBySeason(uid, lastEndedSeason);
                    const myPrevious: UserRankingInfo = myPreviousR.isOk() ? myPreviousR.value : {starCore: 0, rank: 0};
                    this.logger.info(`Season is not open, return leaderboard of previous season ${lastEndedSeason} for user ${uid} = ${JSON.stringify(myPrevious)}`);
                    return ok({
                        rankingList: previousRankingList.value,
                        myData: myPrevious,
                        currentSeason: currentSeason
                    });
                }
            }
            this.logger.warn("Season is not started and no previous season data, return empty leaderboard");
            return ok({
                rankingList: [],
                myData: {
                    starCore: 0,
                    rank: 0,
                },
                currentSeason: currentSeason
            });
        }

        // Lấy về ds tất cả user trong leaderboard, LIMIT 1200 user theo design
        const rankingList = await this.getRankingList();
        if (rankingList.isErr()) {
            this.logger.error("Failed to get ranking list");
            return err(rankingList.error)
        }

        // lấy ra star core ranking của user này vì có thể user này ko nằm trong top ranking trả về
        const myStarCoreR = await this.getUserStarCore(uid);
        let myRanking: UserRankingInfo = {starCore: 0, rank: 0};
        if (myStarCoreR.isOk()) {
            myRanking = myStarCoreR.value;
        }

        this.logger.info(`Current season and my ranking for user ${uid} = ${JSON.stringify(myRanking)} -  season = ${JSON.stringify(currentSeason)}`);

        return ok({
            rankingList: rankingList.value,
            myData: myRanking,
            currentSeason: currentSeason
        });
    }

    /**
     * Get lifetime leaderboard - no season restrictions
     * @param uid
     */
    async getLeaderboardLifetime(uid: number): Promise<Result<LeaderboardLifetime, ApiError>> {
        if (!this.isInitialized) {
            return err(new InitializationError("RankingService is not initialized"));
        }

        // Get ranking list from cache or database
        const rankingList = await this.getRankingListLifetime();
        if (rankingList.isErr()) {
            this.logger.error("Failed to get lifetime ranking list");
            return err(rankingList.error);
        }

        // Get user's lifetime ranking
        const myRankingR = await this.getUserRankingLifetime(uid);
        let myRanking: UserRankingInfo = {starCore: 0, rank: 0};
        if (myRankingR.isOk()) {
            myRanking = myRankingR.value;
        }

        this.logger.info(`Lifetime season and my ranking for user ${uid} - data = ${JSON.stringify(myRanking)}`);

        return ok({
            rankingList: rankingList.value,
            myData: myRanking
        });
    }

    private async getRankingList(): Promise<Result<RankingList[], ApiError>> {
        // Lấy ranking list tử cache trước
        let rankingList: RankingList[];
        const rankingListCache = await this.cache.getLeaderboard();
        if (rankingListCache != null) {
            rankingList = rankingListCache
        }
        // Load từ databaseAccess
        else {
            const rankingListDb = await this.databaseAccess.getLeaderboard(this.helper.getCurrentSeason());
            if (rankingListDb.isErr()) {
                this.logger.error("Failed to get leaderboard");
                return err(rankingListDb.error);
            }
            // uid is only used internally to resolve avatars by uid, strip it here so it
            // never leaks to the client even if the cache round-trip below fails
            rankingList = rankingListDb.value.map(({uid, ...rest}) => rest);
            // Cache leaderboard
            await this.cache.setLeaderboard(rankingListDb.value)

            // Then we get from cache, because it have avatar
            const cached = await this.cache.getLeaderboard();
            if (cached != null && cached.length > 0) {
                rankingList = cached;
            }
        }
        return ok(rankingList);
    }

    private async getUserStarCore(uid: number): Promise<Result<UserRankingInfo, ApiError>> {
        let myRanking: UserRankingInfo = {starCore: 0, rank: 0};
        // Check cache first
        const myStarCoreCache = await this.cache.getUserRanking(uid);
        if (myStarCoreCache != null) {
            myRanking = myStarCoreCache;
        }
        // query databaseAccess
        else {
            const myStarCoreDb = await this.databaseAccess.getUserRanking(uid, this.helper.getCurrentSeason());
            if (myStarCoreDb.isErr()) {
                this.logger.error("Failed to get user star core");
                return err(myStarCoreDb.error);
            }
            myRanking = myStarCoreDb.value;
            // Cache user star core
            await this.cache.setUserRanking(uid, myRanking);
        }
        return ok(myRanking);
    }

    /**
     * Lấy leaderboard của 1 mùa đã kết thúc, cache theo season riêng để ko đè lên cache của mùa hiện tại
     * @private
     */
    private async getRankingListBySeason(season: number): Promise<Result<RankingList[], ApiError>> {
        const rankingListCache = await this.cache.getLeaderboardBySeason(season);
        if (rankingListCache != null) {
            return ok(rankingListCache);
        }
        const rankingListDb = await this.databaseAccess.getLeaderboard(season);
        if (rankingListDb.isErr()) {
            this.logger.error(`Failed to get leaderboard of season ${season}`);
            return err(rankingListDb.error);
        }
        // uid is only used internally to resolve avatars by uid, strip it here so it
        // never leaks to the client even if the cache round-trip below fails
        let rankingList: RankingList[] = rankingListDb.value.map(({uid, ...rest}) => rest);
        await this.cache.setLeaderboardBySeason(season, rankingListDb.value);

        // Then we get from cache, because it have avatar
        const cached = await this.cache.getLeaderboardBySeason(season);
        if (cached != null && cached.length > 0) {
            rankingList = cached;
        }
        return ok(rankingList);
    }

    private async getUserRankingBySeason(uid: number, season: number): Promise<Result<UserRankingInfo, ApiError>> {
        const myRankingCache = await this.cache.getUserRankingBySeason(season, uid);
        if (myRankingCache != null) {
            return ok(myRankingCache);
        }
        const myRankingDb = await this.databaseAccess.getUserRanking(uid, season);
        if (myRankingDb.isErr()) {
            this.logger.error(`Failed to get user ranking of season ${season}`);
            return err(myRankingDb.error);
        }
        await this.cache.setUserRankingBySeason(season, uid, myRankingDb.value);
        return ok(myRankingDb.value);
    }

    /**
     * Dùng để load lại config các mùa trong databaseAccess để tính hiện tại đang là mùa noà
     * Đc gọi khi server khởi động hoặc mùa hiện tại vừa kết thúc để update db và setup config cho mùa sau
     * @private
     */
    private async reloadConfig(): Promise<boolean> {
        // Load config from DB and set up RankingHelper
        const configResult = await this.databaseAccess.loadConfig();
        if (configResult.isErr()) {
            this.logger.error("Failed to load ranking config from databaseAccess: " + configResult.error.message);
            return false;
        }
        // Tìm ra season hiện tại
        let success = this.helper.calculateCurrentSeason(configResult.value);
        // If no current season, try to create next season config
        if (!success) {
            this.logger.warn("Failed to calculate current season, try to create new season config in databaseAccess");
            const nextSeason = this.helper.getNextSeasonConfig();
            if (nextSeason) {
                await this.databaseAccess.createNewSeasonConfig(nextSeason.nextSeasonNumber, nextSeason.startDate, nextSeason.endDate);
                // Reload config
                const configResult2 = await this.databaseAccess.loadConfig();
                if (configResult2.isErr()) {
                    this.logger.error("Failed to reload ranking config after creating new season: " + configResult2.error.message);
                    return false;
                }
                // Tính lại season 1 lần nữa sau khi đã thêm config cho season mới
                success = this.helper.calculateCurrentSeason(configResult2.value);
            }
        }

        if (!success) {
            this.logger.error("Failed to initialize RankingService after trying to create new season config");
            return false;
        }
        // Kiểm tra xem có cần sync lại với database xem mùa nào đang mở ko
        const currentSeason = this.helper.getCurrentSeasonData();
        let syncSeason: number | null = null;
        if (currentSeason && currentSeason.isStarted) {
            // Gọi database để update mùa này bắt đầu
            syncSeason = currentSeason.season
        }
        await this.databaseAccess.syncSeasonWithDb(syncSeason);
        return true;
    }

    private async getRankingListLifetime(): Promise<Result<RankingList[], ApiError>> {
        // Try to get from cache first
        let rankingList: RankingList[];
        const rankingListCache = await this.cache.getLeaderboardLifetime();
        if (rankingListCache != null) {
            rankingList = rankingListCache;
        }
        // Load from database
        else {
            const rankingListDb = await this.databaseAccess.getLeaderboardLifetime(LIMIT_RANKING);
            if (rankingListDb.isErr()) {
                this.logger.error("Failed to get lifetime leaderboard");
                return err(rankingListDb.error);
            }
            // uid is only used internally to resolve avatars by uid, strip it here so it
            // never leaks to the client even if the cache round-trip below fails
            rankingList = rankingListDb.value.map(({uid, ...rest}) => rest);
            // Cache leaderboard
            await this.cache.setLeaderboardLifetime(rankingListDb.value);

            // Then we get from cache, because it have avatar
            const cached = await this.cache.getLeaderboardLifetime();
            if (cached != null && cached.length > 0) {
                rankingList = cached;
            }
        }
        return ok(rankingList);
    }

    private async getUserRankingLifetime(uid: number): Promise<Result<UserRankingInfo, ApiError>> {
        let myRanking: UserRankingInfo = {starCore: 0, rank: 0};
        // Check cache first
        const myRankingCache = await this.cache.getUserRankingLifetime(uid);
        if (myRankingCache != null) {
            myRanking = myRankingCache;
        }
        // Query database
        else {
            const myRankingDb = await this.databaseAccess.getUserRankingLifetime(uid);
            if (myRankingDb.isErr()) {
                this.logger.error("Failed to get user lifetime ranking");
                return err(myRankingDb.error);
            }
            myRanking = myRankingDb.value;
            // Cache user ranking
            await this.cache.setUserRankingLifetime(uid, myRanking);
        }
        return ok(myRanking);
    }

    /**
     * Function chỉ để dùng cho dev tiện tạo config cho nhiều mùa tiếp theo nhanh
     * Được gọi ở SetupMultipleNextSeason.test.ts
     * @param numberNextSeason
     * @private
     */
    private async setupMultipleSeasonConfig(numberNextSeason: number) {
        if (!this.isInitialized) {
            this.logger.error("RankingService is not initialized");
            return;
        }
        if (numberNextSeason < 0 || numberNextSeason > 30) {
            this.logger.warn("Number next season is out of range, set to 30");
            numberNextSeason = 30;
        }
        await this.reloadConfig()
        const nextSeasons = this.helper.setupForMultipleSeasonConfig(numberNextSeason)
        if (!nextSeasons) {
            this.logger.error("Failed to setup multiple season config");
            return;
        }
        for (const nextSeason of nextSeasons) {
            await this.databaseAccess.createNewSeasonConfig(nextSeason.nextSeasonNumber, nextSeason.startDate, nextSeason.endDate);
        }
    }
}
