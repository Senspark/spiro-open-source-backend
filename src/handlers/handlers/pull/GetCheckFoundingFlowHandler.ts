import {ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User} from '../../../models/User';
import {ApiError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from '../../HandlersType';
import {RELEASE_DATE} from '../../PreRegistrationHandler';

// Accounts created within this many days after the release day are "founding" users.
const FOUNDING_WINDOW_DAYS = 30;
const FOUNDING_WINDOW_END = new Date(
    RELEASE_DATE.getTime() + FOUNDING_WINDOW_DAYS * 24 * 60 * 60 * 1000,
);

/**
 * Handler for 'user_checkFoundingFlow' pull requests. Returns true when the user's account was
 * created within 30 days after the release day (a "founding" user), false otherwise.
 */
export default class GetCheckFoundingFlowHandler implements ISubHandler<void, boolean> {
    public readonly requestType = HandlersType.PullCheckFoundingFlow;
    private readonly logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone('[PULL_CHECK_FOUNDING_FLOW]');
    }

    async handle(user: User, payload: void): Promise<Result<boolean, ApiError>> {
        const isFoundingFlow =
            user.createdAt >= RELEASE_DATE && user.createdAt < FOUNDING_WINDOW_END;
        this.logger.info(
            `uid=${user.uid} createdAt=${user.createdAt.toISOString()} isFoundingFlow=${isFoundingFlow}`,
        );
        return ok(isFoundingFlow);
    }

    validatePayload(payload: any): Result<void, ApiError> {
        return ok(undefined);
    }
}