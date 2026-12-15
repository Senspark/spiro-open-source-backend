import {Result} from 'neverthrow';
import {UserBalances} from '../models/User';
import {ApiError} from '../types/Errors';

/**
 * Service for managing user token balances.
 */
export default interface IUserBalanceService {
    /**
     * Query the user_balance table and return balances after the query is complete.
     */
    getBalance(uid: number): Promise<Result<UserBalances, ApiError>>;

    pushBalance(
        uid: number,
        balances: UserBalances
    ): Promise<Result<boolean, ApiError>>;


}
