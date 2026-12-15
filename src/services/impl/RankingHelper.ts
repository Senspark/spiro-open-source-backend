import {err, ok, Result} from "neverthrow";
import {ApiError, InitializationError, ServerError} from "../../types/Errors";
import {CurrentSeason, RankingConfig, RankingConfigDb} from "../../data/RankingData";
import {ILogger} from "../index";

const NUMBER_DAY_IN_ONE_SEASON = 27;

export default class RankingHelper {
    private rankingConfig: RankingConfig | undefined;
    private readonly logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone("[RankingHelper]");
    }

    /**
     * Hàm này sẽ load ranking config từ database, tính ra season hiện tại
     * Nếu ko tính đc season hiện tại hoặc ko có season tiếp theo thì có thể database chưa có config cho season tiếp theo
     * Lúc này sẽ tạo season mới trong database và thử load season config và tính lại season hiện tại 1 lần nữa
     * Nếu lần này vẫn ko được thì sẽ coi như là lỗi ko xác định, response error cho client
     * @private
     */
    calculateCurrentSeason(configDb: RankingConfigDb): boolean {
        const now = new Date();
        let currentSeasonConfig: CurrentSeason | null = null;
        let nextSeasonConfig: CurrentSeason | null = null;
        let minNextSeasonNumber = Number.MAX_SAFE_INTEGER;
        // Tìm season hiện tại
        for (const item of configDb.items) {
            if (item.startDate < now && now < item.endDate) {
                currentSeasonConfig = {
                    season: item.season,
                    startDate: item.startDate,
                    endDate: item.endDate,
                    isStarted: true
                };
                break;
            }
            // Tìm season tiếp theo
            if (item.startDate > now && item.season < minNextSeasonNumber) {
                nextSeasonConfig = {
                    season: item.season,
                    startDate: item.startDate,
                    endDate: item.endDate,
                    isStarted: false
                };
                minNextSeasonNumber = item.season;
            }
        }
        // Đã tìm được season hiện tại
        if (currentSeasonConfig) {
            this.rankingConfig = {
                currentSeason: currentSeasonConfig,
                allSeason: configDb
            };
        }
        // Ko tìm được season hiện tại, nhưng có season tiếp theo, đang trong thời gian nghỉ giữa các season
        else if (nextSeasonConfig) {
            this.rankingConfig = {
                currentSeason: nextSeasonConfig,
                allSeason: configDb
            };
        }
        // Ko tìm được season hiện tại và season tiếp theo, database dang thiếu config, cần add thêm season
        else {
            this.rankingConfig = {
                currentSeason: null,
                allSeason: configDb
            };
            this.logger.error("No current or next season found in ranking config");
        }
        return !!this.rankingConfig.currentSeason;
    }

    /**
     * Helper to calculate next season config
     */
    getNextSeasonConfig(): { nextSeasonNumber: number, startDate: Date, endDate: Date } | null {
        if (!this.rankingConfig || !this.rankingConfig.allSeason) {
            this.logger.error("Cannot create next season config because rankingConfig is undefined");
            return null;
        }
        // Tìm season lớn nhất hiện tại
        let maxSeasonNumber = 0;
        for (const item of this.rankingConfig.allSeason.items) {
            if (item.season > maxSeasonNumber) {
                maxSeasonNumber = item.season;
            }
        }
        const startDateOfMaxSeason = this.rankingConfig.allSeason.items.find(item => item.season === maxSeasonNumber)?.startDate;
        if (!startDateOfMaxSeason) {
            this.logger.error("Cannot find start date of max season");
            return null;
        }
        // Tính ngày bắt đầu của season tiếp theo = ngày bắt đầu mùa lớn nhất + 1 tháng
        const startDate = new Date(startDateOfMaxSeason);
        startDate.setMonth(startDate.getMonth() + 1);
        // Đặt ngày là 1 nếu không phải là 1
        if (startDate.getDate() !== 1) {
            startDate.setDate(1);
        }

        // Kiểm tra nếu startDate vẫn trong quá khứ, tiếp tục thêm tháng cho đến khi nó ở tương lai hoặc tháng hiện tại
        const now = new Date();
        const currentYearMonth = now.getFullYear() * 12 + now.getMonth();
        let startYearMonth = startDate.getFullYear() * 12 + startDate.getMonth();

        while (startYearMonth < currentYearMonth) {
            startDate.setMonth(startDate.getMonth() + 1);
            // Đảm bảo ngày vẫn là 1
            if (startDate.getDate() !== 1) {
                startDate.setDate(1);
            }
            startYearMonth = startDate.getFullYear() * 12 + startDate.getMonth();
        }

        // Tính ngày kết thúc của mùa tiếp theo = startDate + (NUMBER_DAY_IN_ONE_SEASON - 1) ngày và đặt giờ là 23:59:59 UTC
        const endDate = new Date(startDate);
        endDate.setDate(endDate.getDate() + (NUMBER_DAY_IN_ONE_SEASON - 1));
        endDate.setUTCHours(23, 59, 59, 0);

        const nextSeasonNumber = maxSeasonNumber + 1;
        return {nextSeasonNumber, startDate, endDate};
    }

    /**
     * Helper to calculate multiple upcoming season configurations
     * @param numberNextSeason Number of next seasons to generate
     * @returns Array of season configurations or null if an error occurs
     */
    setupForMultipleSeasonConfig(numberNextSeason: number): Array<{
        nextSeasonNumber: number,
        startDate: Date,
        endDate: Date
    }> | null {
        if (!this.rankingConfig || !this.rankingConfig.allSeason) {
            this.logger.error("Cannot create multiple season configs because rankingConfig is undefined");
            return null;
        }

        // Tìm season lớn nhất hiện tại
        let maxSeasonNumber = 0;
        for (const item of this.rankingConfig.allSeason.items) {
            if (item.season > maxSeasonNumber) {
                maxSeasonNumber = item.season;
            }
        }

        const startDateOfMaxSeason = this.rankingConfig.allSeason.items.find(item => item.season === maxSeasonNumber)?.startDate;
        if (!startDateOfMaxSeason) {
            this.logger.error("Cannot find start date of max season");
            return null;
        }

        const seasonConfigs: Array<{ nextSeasonNumber: number, startDate: Date, endDate: Date }> = [];

        // Tính ngày bắt đầu cho season đầu tiên
        let startDate = new Date(startDateOfMaxSeason);
        startDate.setMonth(startDate.getMonth() + 1);

        // Đặt ngày là 1 nếu không phải là 1
        if (startDate.getDate() !== 1) {
            startDate.setDate(1);
        }

        for (let i = 0; i < numberNextSeason; i++) {
            // Tạo bản sao của startDate để tránh tham chiếu
            const seasonStartDate = new Date(startDate);

            // Tính ngày kết thúc của mùa = startDate + (NUMBER_DAY_IN_ONE_SEASON - 1) ngày và đặt giờ là 23:59:59 UTC
            const endDate = new Date(seasonStartDate);
            endDate.setDate(endDate.getDate() + (NUMBER_DAY_IN_ONE_SEASON - 1));
            endDate.setUTCHours(23, 59, 59, 0);

            const nextSeasonNumber = maxSeasonNumber + 1 + i;

            seasonConfigs.push({nextSeasonNumber, startDate: seasonStartDate, endDate});

            // Tính ngày bắt đầu cho season tiếp theo, sử dụng logic tương tự như ở đầu
            startDate = new Date(seasonStartDate);
            startDate.setMonth(startDate.getMonth() + 1);
            // Đặt ngày là 1 nếu không phải là 1
            if (startDate.getDate() !== 1) {
                startDate.setDate(1);
            }
        }

        return seasonConfigs;
    }

    getCurrentSeason(): number {
        return this.rankingConfig?.currentSeason?.season || 0;
    }

    getCurrentSeasonData(): CurrentSeason | null {
        return this.rankingConfig?.currentSeason || null;
    }

    /**
     * Tìm mùa gần nhất đã kết thúc (endDate < now), dùng để trả leaderboard mùa trước khi mùa hiện tại đã đóng
     * @returns season number hoặc null nếu chưa có mùa nào kết thúc
     */
    getLastEndedSeason(): number | null {
        const items = this.rankingConfig?.allSeason?.items;
        if (!items) {
            return null;
        }
        const now = new Date();
        let lastEndedSeason: number | null = null;
        for (const item of items) {
            if (item.endDate < now && (lastEndedSeason === null || item.season > lastEndedSeason)) {
                lastEndedSeason = item.season;
            }
        }
        return lastEndedSeason;
    }

    /**
     * Check xem mùa hiện tại đã bắt đầu chưa để cho phép load leaderboard và update ranking
     * @private
     */
    isSeasonStarted(): boolean {
        return this.rankingConfig?.currentSeason?.isStarted || false;
    }

    /**
     * Dùng để check mỗi khi có request update leaderboard và mùa đang đóng để có thể mở mùa mới
     * @private
     */
    isCanStartNewSeason(): Result<boolean, ApiError> {
        if (!this.rankingConfig || !this.rankingConfig.currentSeason) {
            return err(new InitializationError("RankingService is not initialized properly"));
        }
        // Mùa mới đã bắt đầu rồi, ko cần update gì, nên gọi tới đây là lỗi
        if (this.rankingConfig.currentSeason.isStarted) {
            this.logger.error("Try to start new season but current season is already started");
            return err(new ServerError());
        }
        const now = new Date();
        // Mùa mới chưa sẵn sàng
        if (this.rankingConfig.currentSeason.startDate > now) {
            return ok(false);
        }
        // Mùa mới đã sẵn sàng để bắt đầu
        return ok(true);
    }

    setSeasonStarted(): void {
        if (this.rankingConfig && this.rankingConfig.currentSeason) {
            this.rankingConfig.currentSeason.isStarted = true;
        }
    }

    /**
     * Mùa mới chưa bắt đầu hoặc mùa hiện tại đã kết thúc thì ko cho phép get leaderboard
     */
    isAllowGetLeaderboard(): boolean {
        // If season hasn't started, leaderboard is not available
        if (!this.isSeasonStarted()) {
            return false;
        }

        // Check if current season has ended
        const seasonEndedResult = this.isCurrentSeasonEnded();

        // If there was an error checking or season has ended, leaderboard is not available
        if (seasonEndedResult.isErr() || seasonEndedResult.value) {
            return false;
        }

        // Season has started and has not ended, leaderboard is available
        return true;
    }

    /**
     * Dùng để check mỗi khi có request update leaderboard để đảm bảo sẽ kết thúc mùa đúng time
     * @private
     */
    isCurrentSeasonEnded(): Result<boolean, ApiError> {
        if (!this.rankingConfig || !this.rankingConfig.currentSeason) {
            return err(new InitializationError("RankingService is not initialized properly"));
        }
        //Mùa hiện tại đang chưa mở nên ko cần check nữa vì đã check ở isSeasonStarted, vô case này thì do bug rồi
        if (!this.rankingConfig.currentSeason.isStarted) {
            this.logger.error("Current season is not started, not need check end season");
            return err(new ServerError("Current season is not started"));
        }
        const now = new Date();
        // Mùa đã kết thúc rồi, cần update lại database
        if (this.rankingConfig.currentSeason.endDate < now) {
            return ok(true);
        }
        // Mùa vẫn đang diễn ra, progress bình thường
        return ok(false);
    }

    setSeasonEnded(): void {
        if (this.rankingConfig && this.rankingConfig.currentSeason) {
            this.rankingConfig.currentSeason.isStarted = false;
        }
    }
}
