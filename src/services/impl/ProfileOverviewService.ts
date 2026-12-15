import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import IRedisDatabase from "../IRedisDatabase";
import IProfileOverviewService from "../IProfileOverviewService";
import {UserBalanceRepo} from "./repo/UserBalanceRepo";
import UserGameDataRepo from "./repo/UserGameDataRepo";
import ProfileOverviewCache from "./ProfileOverviewCache";
import ZenPointDailyCache from "./ZenPointDailyCache";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {DailyZenPoint, ProfileOverview} from "../../data/CommunityData";
import {TokenType} from "../../types/TokenType";

/** How many days `getWeeklyZenPoint` covers, today (UTC) included. */
const WEEKLY_DAYS = 7;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export default class ProfileOverviewService implements IProfileOverviewService {
    private readonly logger: ILogger;
    private readonly balanceRepo: UserBalanceRepo;
    private readonly gameDataRepo: UserGameDataRepo;
    private readonly cache: ProfileOverviewCache;
    private readonly zenPointDailyCache: ZenPointDailyCache;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        redis: IRedisDatabase,
        logger: ILogger,
    ) {
        this.logger = logger.clone("[ProfileOverviewService]");
        this.balanceRepo = new UserBalanceRepo(this.logger);
        this.gameDataRepo = new UserGameDataRepo(this.logger);
        this.cache = new ProfileOverviewCache(redis, this.logger);
        this.zenPointDailyCache = new ZenPointDailyCache(redis, this.logger);
    }

    async getCommunityOverview(uid: number): Promise<Result<ProfileOverview, ApiError>> {
        const cached = await this.cache.get(uid);
        if (cached) {
            return ok(cached);
        }

        const overviewR = await this.loadOverview(uid);
        if (overviewR.isErr()) {
            return err(overviewR.error);
        }

        await this.cache.set(uid, overviewR.value);
        return ok(overviewR.value);
    }

    async getWeeklyZenPoint(uid: number): Promise<Result<DailyZenPoint[], ApiError>> {
        const dates = recentUtcDates(WEEKLY_DAYS);

        let rows = await this.zenPointDailyCache.get(uid);
        if (!rows) {
            const rowsR = await this.balanceRepo.getZenPointDaily(uid, dates[0], this.databaseManager);
            if (rowsR.isErr()) {
                return err(rowsR.error);
            }
            rows = rowsR.value;
            await this.zenPointDailyCache.set(uid, rows);
        }

        // The window is laid over the rows here rather than cached, so an entry cached
        // yesterday still answers with today as its last day.
        const byDate = new Map(rows.map(row => [row.date, row.zenPoint]));
        return ok(dates.map(date => ({date, zenPoint: byDate.get(date) ?? 0})));
    }

    async invalidate(uid: number): Promise<void> {
        await Promise.all([
            this.cache.remove(uid),
            this.zenPointDailyCache.remove(uid),
        ]);
    }

    /**
     * The stored meditation `streak_count`, the ZEN_POINT / STAR_CORE balances, and playtime
     * (stored in minutes). Balances and playtime are floored to whole numbers, as the client
     * displays them.
     */
    private async loadOverview(uid: number): Promise<Result<ProfileOverview, ApiError>> {
        const [streakR, balancesR, playtimeR] = await Promise.all([
            this.gameDataRepo.getUserStreak(uid, 'meditation', this.databaseManager),
            this.balanceRepo.getBalances(uid, this.databaseManager),
            this.gameDataRepo.getUserPlaytime(uid, this.databaseManager),
        ]);
        if (streakR.isErr()) return err(streakR.error);
        if (balancesR.isErr()) return err(balancesR.error);
        if (playtimeR.isErr()) return err(playtimeR.error);

        return ok({
            streak: streakR.value.streakCount,
            zenPoint: Math.floor(balancesR.value.get(TokenType.ZEN_POINT) ?? 0),
            starCore: Math.floor(balancesR.value.get(TokenType.STAR_CORE) ?? 0),
            totalPlaytime: Math.floor(Number(playtimeR.value) || 0),
        });
    }
}

/** The last `days` UTC calendar dates as `YYYY-MM-DD`, oldest first, today last. */
function recentUtcDates(days: number): string[] {
    const now = Date.now();
    const dates: string[] = [];
    for (let back = days - 1; back >= 0; back--) {
        dates.push(new Date(now - back * ONE_DAY_MS).toISOString().slice(0, 10));
    }
    return dates;
}
