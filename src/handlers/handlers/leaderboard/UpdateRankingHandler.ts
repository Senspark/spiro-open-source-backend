import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {err, ok, Result} from "neverthrow";
import {ApiError, InputValidationError} from "../../../types/Errors";
import IRankingService from "../../../services/IRankingService";

export type UpdateRankingPayload = {
    starCore: number
};

export default class UpdateRankingHandler implements ISubHandler<UpdateRankingPayload, boolean> {
    public readonly requestType = HandlersType.PushRanking;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly rankingService: IRankingService,
    ) {
        this.logger = logger.clone('[UPDATE_USER_RANKING]');
    }

    async handle(user: User, payload: UpdateRankingPayload): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Update ranking for user: ${user.uid} - ${user.userName}, starCore: ${payload.starCore}`);
        return await this.rankingService.updateRanking(user.uid, user.userName, payload.starCore)
    }

    validatePayload(payload: UpdateRankingPayload): Result<UpdateRankingPayload, ApiError> {
        const amount = payload.starCore;
        if (isNaN(amount) || amount <= 0) {
            return err(new InputValidationError('Invalid star core specified for update ranking'));
        }
        return ok({
            starCore: amount,
        } as UpdateRankingPayload);
    }
}
