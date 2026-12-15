import IUserService from "../IUserService";
import {err, ok, Result} from "neverthrow";
import {ApiError, InputValidationError} from "../../types/Errors";
import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import {UserRepo} from "./repo/UserRepo";

const TAG = '[UserService]';

export default class UserService implements IUserService {
    private readonly logger: ILogger;
    private readonly userRepo: UserRepo;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        logger: ILogger
    ) {
        this.logger = logger.clone(TAG);
        this.userRepo = new UserRepo(logger);
    }

    /**
     * Change username for a user
     * @param uid User ID
     * @param newUserName New username to set
     * @returns Result containing updated user data on success
     */
    async changeName(uid: number, newUserName: string): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Changing username for uid=${uid} to ${newUserName}`);

        // Validate username format (basic validation)
        if (!newUserName || newUserName.trim() === '') {
            return err(new InputValidationError('Username must be a non-empty string'));
        }

        const trimmedUserName = newUserName.trim();

        // Additional validation rules (you can adjust these as needed)
        if (trimmedUserName.length < 3 || trimmedUserName.length > 12) {
            return err(new InputValidationError('Username must be between 3 and 12 characters'));
        }

        // Check if username contains only allowed characters (alphanumeric, underscore, hyphen)
        const usernameRegex = /^[a-zA-Z0-9]+$/;
        if (!usernameRegex.test(trimmedUserName)) {
            return err(new InputValidationError('Username can only contain letters, numbers'));
        }

        // Check if username is available
        const canUseR = await this.userRepo.canUseThisName(trimmedUserName, uid, this.databaseManager);
        if (canUseR.isErr()) {
            this.logger.error(`Failed to check username availability: ${canUseR.error.message}`);
            return err(canUseR.error);
        }

        if (!canUseR.value) {
            this.logger.warn(`Username ${trimmedUserName} is already taken`);
            return ok(false);
        }

        // Change the username
        const changeNameR = await this.userRepo.changeName(uid, trimmedUserName, this.databaseManager);
        if (changeNameR.isErr()) {
            this.logger.error(`Failed to change username: ${changeNameR.error.message}`);
            return err(changeNameR.error);
        }
        return ok(true);
    }

    async isPremiumV2(uid: number): Promise<Result<boolean, ApiError>> {
        const result = await this.userRepo.isPremiumV2(uid, this.databaseManager);
        if (result.isErr()) {
            this.logger.error(`Failed to check premium status (v2): ${result.error.message}`);
            return err(result.error);
        }
        return ok(result.value);
    }
}
