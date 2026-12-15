import {ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User} from '../../../models/User';
import {ApiError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from "../../HandlersType";
import IUserGameDataService from '../../../services/IUserGameDataService';
import {UserStreak} from '../../../types/StreakTypes';

/**
 * Handler for 'user_streak' pull requests that returns all user's streak information
 */
export default class GetUserStreakHandler implements ISubHandler<void, UserStreak[]> {
    public readonly requestType = HandlersType.PullStreak;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userGameDataService: IUserGameDataService,
    ) {
        this.logger = logger.clone('[PULL_STREAK]');
    }

    async handle(user: User, payload: void): Promise<Result<UserStreak[], ApiError>> {
        this.logger.info(`Getting all streaks for user: uid=${user.uid}, username=${user.userName}`);

        return await this.userGameDataService.getUserAllStreaks(user.uid);
    }

    validatePayload(payload: any): Result<void, ApiError> {
        return ok(undefined);
    }
}
