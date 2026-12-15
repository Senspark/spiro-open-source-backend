import {err, ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User} from '../../../models/User';
import {ApiError, InputValidationError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from "../../HandlersType";
import IUserGameDataService from '../../../services/IUserGameDataService';

/**
 * Handler for 'push_playtime_v2' push requests. The payload is the playtime delta
 * that gets stacked on top of the user's current playtime stored on the server.
 */
export default class PushUserPlaytimeV2Handler implements ISubHandler<number, void> {
    public readonly requestType = HandlersType.PushPlaytimeV2;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userGameDataService: IUserGameDataService,
    ) {
        this.logger = logger.clone('[PUSH_PLAYTIME_V2]');
    }

    async handle(user: User, payload: number): Promise<Result<void, ApiError>> {
        this.logger.info(`Adding playtime delta for user: uid=${user.uid}, username=${user.userName}, delta=${payload}`);

        const result = await this.userGameDataService.addUserPlaytime(user.uid, payload);
        if (result.isErr()) {
            return err(result.error);
        }

        return ok(undefined);
    }

    validatePayload(payload: number): Result<number, ApiError> {
        if (typeof payload !== 'number' || !Number.isFinite(payload) || payload < 0) {
            this.logger.warn(`Invalid playtime delta value: ${payload}`);
            return err(new InputValidationError(`Invalid playtime delta value: ${payload}`));
        }

        return ok(payload);
    }
}