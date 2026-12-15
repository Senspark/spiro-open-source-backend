import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IRankingService from "../../../services/IRankingService";
import {LeaderboardLifetime} from "../../../data/RankingData";


export default class GetLeaderboardLifetimeHandler implements ISubHandler<void, LeaderboardLifetime> {
    public readonly requestType = HandlersType.LeaderboardLifetime;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly rankingService: IRankingService
    ) {
        this.logger = logger.clone('[GET_LEADERBOARD_LIFETIME]');
    }

    async handle(user: User, payload: undefined): Promise<Result<LeaderboardLifetime, ApiError>> {
        this.logger.info(`Getting lifetime leaderboard for user = [${user.uid}] - ${user.userName}`);
        return await this.rankingService.getLeaderboardLifetime(user.uid);
    }

    validatePayload(payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}

