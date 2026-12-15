import {err, ok, Result} from 'neverthrow';
import ILogger from '../services/ILogger';
import {IQueryExecutor} from '../services/IDatabaseManager';
import {ApiError} from '../types/Errors';

export class PreRegistrationRepo {
    constructor(private readonly logger: ILogger) {
    }

    /**
     * Atomically claims the pre-registration reward for uid: inserts a new row, or flips
     * claimed from false to true on an existing one. The UPDATE only fires when claimed is
     * still false, so concurrent calls for the same uid can never both succeed - resolves to
     * true only on the call that actually performs the claim.
     */
    async claim(uid: number, executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        const resR = await executor.query(
            `INSERT INTO user_pre_registration (uid, claimed, claimed_at)
       VALUES ($1, true, NOW())
       ON CONFLICT (uid) DO UPDATE
         SET claimed = true, claimed_at = NOW()
         WHERE user_pre_registration.claimed = false
       RETURNING uid;`,
            [uid]
        );
        if (resR.isErr()) {
            this.logger.error(`Failed to claim pre-registration for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(resR.value.rows.length > 0);
    }
}
