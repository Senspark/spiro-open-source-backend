import {err, ok, Result} from 'neverthrow';
import ISubHandler from '../../ISubHandler';
import {User} from '../../../models/User';
import {ApiError, InputValidationError} from '../../../types/Errors';
import ILogger from '../../../services/ILogger';
import {HandlersType} from "../../HandlersType";
import IUserGameDataService from '../../../services/IUserGameDataService';
import {Activity, UserStreak} from '../../../types/StreakTypes';

/**
 * Handler for 'push_streak' push requests that updates all user's streak information at once
 */
export default class PushUserStreakHandler implements ISubHandler<UserStreak[], void> {
    public readonly requestType = HandlersType.PushStreak;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userGameDataService: IUserGameDataService,
    ) {
        this.logger = logger.clone('[PUSH_STREAK]');
    }

    async handle(user: User, payload: UserStreak[]): Promise<Result<void, ApiError>> {
        this.logger.info(`Updating ${payload.length} streaks for user: uid=${user.uid}, username=${user.userName}`);

        // Update each streak in sequence
        for (const streak of payload) {
            const result = await this.userGameDataService.pushUserStreak(user.uid, streak);
            if (result.isErr()) {
                return result;
            }
        }

        return ok(undefined);
    }

    validatePayload(payload: UserStreak[]): Result<UserStreak[], ApiError> {
        const validTypes: Activity[] = ['walk', 'meditation', 'freeze', 'days', 'recovery'];
        const validatedStreaks: UserStreak[] = [];

        for (const streak of payload) {
            if (!streak.type || !validTypes.includes(streak.type)) {
                this.logger.warn(`Invalid activity type: ${streak.type}`);
                return err(new InputValidationError(`Invalid activity type: ${streak.type}`));
            }

            // Only the 'days' entry carries a meaningful 7-day history; other entries default it.
            const daysStatus = this.validateDaysStatus(streak.daysStatus);
            if (daysStatus.isErr()) {
                return err(daysStatus.error);
            }

            const recoveryTimeAccumulated = streak.recoveryTimeAccumulated ?? 0;
            if (typeof recoveryTimeAccumulated !== 'number' || !Number.isFinite(recoveryTimeAccumulated) || recoveryTimeAccumulated < 0) {
                this.logger.warn(`Invalid recoveryTimeAccumulated: ${streak.recoveryTimeAccumulated}`);
                return err(new InputValidationError(`Invalid recoveryTimeAccumulated: ${streak.recoveryTimeAccumulated}`));
            }

            validatedStreaks.push({
                type: streak.type as Activity,
                // For the 'freeze' entry this is the owned freeze-item count.
                streakCount: streak.streakCount ?? 0,
                lastActivityDate: streak.lastActivityDate || null,
                // claimed is derived server-side on read (from lastActivityDate) and
                // ignored on push; this value is unused.
                claimed: false,
                daysStatus: daysStatus.value,
                recoveryStartDate: streak.recoveryStartDate || null,
                recoveryTimeAccumulated
            });
        }

        return ok(validatedStreaks);
    }

    // Normalizes to exactly 7 integers in [0, 3] (StreakDayStatus). Absent -> all-UnChecked.
    private validateDaysStatus(daysStatus: unknown): Result<number[], ApiError> {
        if (daysStatus == null) {
            return ok([0, 0, 0, 0, 0, 0, 0]);
        }

        if (!Array.isArray(daysStatus) || daysStatus.length !== 7) {
            this.logger.warn(`Invalid daysStatus (expected 7 entries): ${JSON.stringify(daysStatus)}`);
            return err(new InputValidationError('daysStatus must be an array of 7 entries'));
        }

        for (const value of daysStatus) {
            if (!Number.isInteger(value) || value < 0 || value > 3) {
                this.logger.warn(`Invalid daysStatus value: ${value}`);
                return err(new InputValidationError(`Invalid daysStatus value: ${value}`));
            }
        }

        return ok(daysStatus as number[]);
    }
}
