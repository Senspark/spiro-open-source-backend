import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IRankingService from "../../../services/IRankingService";
import {Leaderboard} from "../../../data/RankingData";


export default class GetLeaderboardHandler implements ISubHandler<void, Leaderboard> {
    public readonly requestType = HandlersType.Leaderboard;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly rankingService: IRankingService,
    ) {
        this.logger = logger.clone('[GET_LEADERBOARD]');
    }

    async handle(user: User, payload: undefined): Promise<Result<Leaderboard, ApiError>> {
        return await this.rankingService.getLeaderboard(user.uid);
    }

    validatePayload(payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}
