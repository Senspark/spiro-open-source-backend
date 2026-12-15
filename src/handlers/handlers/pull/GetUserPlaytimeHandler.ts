import {ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User} from '../../../models/User';
import {ApiError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from "../../HandlersType";
import IUserGameDataService from '../../../services/IUserGameDataService';

/**
 * Handler for 'user_playtime' pull requests that returns user's playtime information
 */
export default class GetUserPlaytimeHandler implements ISubHandler<void, number> {
    public readonly requestType = HandlersType.PullPlaytime;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userGameDataService: IUserGameDataService,
    ) {
        this.logger = logger.clone('[PULL_PLAYTIME]');
    }

    async handle(user: User, payload: void): Promise<Result<number, ApiError>> {
        this.logger.info(`Getting playtime for user: uid=${user.uid}, username=${user.userName}`);

        return await this.userGameDataService.getUserPLaytime(user.uid);
    }

    validatePayload(payload: any): Result<void, ApiError> {
        return ok(undefined);
    }
}
