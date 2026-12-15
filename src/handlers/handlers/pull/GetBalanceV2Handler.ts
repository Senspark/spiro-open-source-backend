import {err, ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User} from '../../../models/User';
import {ApiError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from "../../HandlersType";
import IUserBalanceService from '../../../services/IUserBalanceService';
import {TokenType, UserBalanceDataV2} from "../../../types/TokenType";


/**
 * Handler for 'user_balance_v2' pull requests that returns user's token balances.
 * Same as GetBalanceHandler, but the response uses zenPoint instead of spiritPoint,
 * read from its own TokenType.ZEN_POINT row (separate from the legacy
 * TokenType.SPIRIT balance used by old clients).
 */
export default class GetBalanceV2Handler implements ISubHandler<void, UserBalanceDataV2> {
    public readonly requestType = HandlersType.PullBalanceV2;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userBalanceService: IUserBalanceService,
    ) {
        this.logger = logger.clone('[GET_BALANCE_V2]');
    }

    async handle(user: User, payload: undefined): Promise<Result<UserBalanceDataV2, ApiError>> {
        this.logger.info(`Getting balance for user: uid=${user.uid}, username=${user.userName}`);

        const balancesR = await this.userBalanceService.getBalance(user.uid);
        if (balancesR.isErr()) {
            this.logger.error(`Failed to get balance for user ${user.userName}: ${balancesR.error.message}`);
            return err(balancesR.error);
        }
        const userBalanceData: UserBalanceDataV2 = {
            starCore: balancesR.value.get(TokenType.STAR_CORE) || 0,
            zenPoint: balancesR.value.get(TokenType.ZEN_POINT) || 0,
            token: balancesR.value.get(TokenType.TOKEN) || 0,
        }
        this.logger.debug(`Retrieved balances for user ${user.uid}: ${JSON.stringify(userBalanceData)}`);


        return ok(userBalanceData);
    }

    validatePayload(payload: any): Result<void, ApiError> {
        return ok(undefined);

    }
}
