import {err, ok, Result} from 'neverthrow';
import IUserBalanceService from '../IUserBalanceService';
import IDatabaseManager from '../IDatabaseManager';
import ILogger from '../ILogger';
import {UserBalances} from '../../models/User';
import {ApiError} from '../../types/Errors';
import {UserBalanceRepo} from './repo/UserBalanceRepo';
import IProfileOverviewService from '../IProfileOverviewService';

export default class UserBalanceService implements IUserBalanceService {
    private readonly logger: ILogger;
    private readonly repo: UserBalanceRepo;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        private readonly profileOverviewService: IProfileOverviewService,
        logger: ILogger
    ) {
        this.logger = logger.clone('[USER_BAL]');
        this.repo = new UserBalanceRepo(this.logger);
    }

    async getBalance(uid: number): Promise<Result<UserBalances, ApiError>> {
        const balanceQueryR = await this.repo.getBalances(uid, this.databaseManager);

        if (balanceQueryR.isErr()) {
            this.logger.error(`Failed to query user balances: ${balanceQueryR.error.message}`);
            return err(balanceQueryR.error);
        }

        return ok(balanceQueryR.value);
    }

    async pushBalance(
        uid: number,
        balances: UserBalances
    ): Promise<Result<boolean, ApiError>> {
        const resultR = await this.repo.pushBalances(uid, balances, this.databaseManager);
        if (resultR.isErr()) {
            this.logger.error(`Failed to push user balances: ${resultR.error.message}`);
            return err(resultR.error);
        }

        await this.profileOverviewService.invalidate(uid);
        return ok(true);
    }
}
