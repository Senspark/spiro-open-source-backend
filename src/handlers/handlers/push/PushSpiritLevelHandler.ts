import {ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User} from '../../../models/User';
import {ApiError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from "../../HandlersType";
import IUserGameDataService from '../../../services/IUserGameDataService';
import {UserSpiritLevel} from '../../../types/UserSpiritLevel';

/**
 * Handler for 'push_spirit_level' push requests that updates user's spirit level information
 */
export default class PushSpiritLevelHandler implements ISubHandler<UserSpiritLevel, void> {
    public readonly requestType = HandlersType.PushSpiritLevel;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userGameDataService: IUserGameDataService,
    ) {
        this.logger = logger.clone('[PUSH_SPIRIT_LEVEL]');
    }

    async handle(user: User, payload: UserSpiritLevel): Promise<Result<void, ApiError>> {
        this.logger.info(`Updating spirit level for user: uid=${user.uid}, username=${user.userName}`);

        return await this.userGameDataService.pushSpiritLevel(user.uid, payload);
    }

    validatePayload(payload: UserSpiritLevel): Result<UserSpiritLevel, ApiError> {
        return ok({
            level: payload.level ?? 1,
            levelName: payload.levelName ?? 'Awakening',
            minSpiritPoint: payload.minSpiritPoint ?? 0,
            maxSpiritPoint: payload.maxSpiritPoint ?? 50
        });
    }
}
