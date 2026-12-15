import {ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User} from '../../../models/User';
import {ApiError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from "../../HandlersType";
import IUserGameDataService from '../../../services/IUserGameDataService';
import {UserSpiritLevel} from '../../../types/UserSpiritLevel';

/**
 * Handler for 'user_spirit_level' pull requests that returns user's spirit level information
 */
export default class GetSpiritLevelHandler implements ISubHandler<void, UserSpiritLevel> {
    public readonly requestType = HandlersType.PullSpiritLevel;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userGameDataService: IUserGameDataService,
    ) {
        this.logger = logger.clone('[PULL_SPIRIT_LEVEL]');
    }

    async handle(user: User, payload: undefined): Promise<Result<UserSpiritLevel, ApiError>> {
        this.logger.info(`Getting spirit level for user: uid=${user.uid}, username=${user.userName}`);

        return await this.userGameDataService.getSpiritLevel(user.uid);
    }

    validatePayload(payload: any): Result<void, ApiError> {
        return ok(undefined);
    }
}
