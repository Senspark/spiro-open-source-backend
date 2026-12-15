import {ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User, UserBalances} from '../../../models/User';
import {ApiError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from "../../HandlersType";
import IUserBalanceService from '../../../services/IUserBalanceService';
import {TokenType, UserBalanceDataV2} from "../../../types/TokenType";

/**
 * Handler for 'push_balance_v2' push requests that updates a user's token balances.
 * Same as PushBalanceHandler, but the client payload uses zenPoint instead of
 * spiritPoint, and is stored under its own TokenType.ZEN_POINT row (separate
 * from the legacy TokenType.SPIRIT balance used by old clients).
 */
export default class PushBalanceV2Handler implements ISubHandler<UserBalances, boolean> {
    public readonly requestType = HandlersType.PushBalanceV2;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userBalanceService: IUserBalanceService,
    ) {
        this.logger = logger.clone('[PUSH_BALANCE_V2]');
    }

    async handle(user: User, payload: UserBalances): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing balance for user: uid=${user.uid}, username=${user.userName}`);

        return await this.userBalanceService.pushBalance(user.uid, payload);
    }

    validatePayload(payload: UserBalanceDataV2): Result<UserBalances, ApiError> {
        let star = payload.starCore;
        let zen = payload.zenPoint;
        let token = payload.token;
        const balances = new Map<TokenType, number>();
        if (isNaN(star) || star < 0) {
            star = 0;
        }
        if (isNaN(zen) || zen < 0) {
            zen = 0;
        }
        if (isNaN(token) || token < 0) {
            token = 0;
        }
        balances.set(TokenType.STAR_CORE, star);
        balances.set(TokenType.ZEN_POINT, zen);
        balances.set(TokenType.TOKEN, token);
        return ok(balances);
    }
}
