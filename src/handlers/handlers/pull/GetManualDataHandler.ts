import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IManualDataService from "../../../services/IManualDataService";
import {ManualData} from "../../../data/ManualData";

export default class GetManualDataHandler implements ISubHandler<void, ManualData | null> {
    public readonly requestType = HandlersType.PullManualData;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly manualDataService: IManualDataService,
    ) {
        this.logger = logger.clone('[GET_MANUAL_DATA]');
    }

    async handle(user: User, _payload: undefined): Promise<Result<ManualData | null, ApiError>> {
        this.logger.info(`Getting manual data for user: uid=${user.uid}, username=${user.userName}`);
        return await this.manualDataService.getManualData(user.uid);
    }

    validatePayload(_payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}
