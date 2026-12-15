import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IDailyDataService from "../../../services/IDailyDataService";
import {DailyData} from "../../../data/DailyData";

export default class GetDailyDataHandler implements ISubHandler<void, DailyData | null> {
    public readonly requestType = HandlersType.PullDailyData;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly dailyDataService: IDailyDataService,
    ) {
        this.logger = logger.clone('[GET_DAILY_DATA]');
    }

    async handle(user: User, _payload: undefined): Promise<Result<DailyData | null, ApiError>> {
        this.logger.info(`Getting daily data for user: uid=${user.uid}, username=${user.userName}`);
        return await this.dailyDataService.getDailyData(user.uid);
    }

    validatePayload(_payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}