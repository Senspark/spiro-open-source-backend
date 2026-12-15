import {err, ok, Result} from "neverthrow";
import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ApiError, InputValidationError} from "../../../types/Errors";
import IDailyDataService from "../../../services/IDailyDataService";
import {DailyData} from "../../../data/DailyData";

export default class PushDailyDataHandler implements ISubHandler<DailyData, boolean> {
    public readonly requestType = HandlersType.PushDailyData;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly dailyDataService: IDailyDataService,
    ) {
        this.logger = logger.clone('[PUSH_DAILY_DATA]');
    }

    async handle(user: User, payload: DailyData): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing daily data for user: uid=${user.uid}, username=${user.userName}, date=${payload.date}`);
        return await this.dailyDataService.pushDailyData(user.uid, payload);
    }

    validatePayload(payload: any): Result<DailyData, ApiError> {
        if (!payload || typeof payload !== 'object') {
            return err(new InputValidationError(`Invalid daily data payload: ${JSON.stringify(payload)}`));
        }

        if (payload.date === undefined || payload.date === null || `${payload.date}`.trim() === '') {
            return err(new InputValidationError(`Invalid daily data 'date': ${payload.date}`));
        }

        // Whole object is replaced wholesale on push; normalize types so a malformed
        // field can't poison the stored blob.
        return ok({
            date: `${payload.date}`,
            starCore: Number(payload.starCore) || 0,
            step: Number(payload.step) || 0,
            kcal: Number(payload.kcal) || 0,
            starCoreClaimedMask: Number(payload.starCoreClaimedMask) || 0,
            stepClaimedMask: Number(payload.stepClaimedMask) || 0,
            kcalClaimedMask: Number(payload.kcalClaimedMask) || 0,
            feedingUnlock: Number(payload.feedingUnlock) || 0,
            kcalUnlock: Number(payload.kcalUnlock) || 0,
            kcalTimeUnlock: Number(payload.kcalTimeUnlock) || 0,
            walkingUnlock: Number(payload.walkingUnlock) || 0,
            walkingTimeUnlock: Number(payload.walkingTimeUnlock) || 0,
            lastUpdate: Number(payload.lastUpdate) || 0,
        });
    }
}