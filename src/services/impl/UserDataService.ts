import {err, ok, Result} from "neverthrow";
import IUserDataService from "../IUserDataService";
import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import IRedisDatabase from "../IRedisDatabase";
import UserDataRepo from "./repo/UserDataRepo";
import UserDataCache from "./UserDataCache";
import {ApiError} from "../../types/Errors";
import {UserData} from "../../data/UserData";

const TAG = '[UserDataService]';

export default class UserDataService implements IUserDataService {
    private readonly logger: ILogger;
    private readonly userDataRepo: UserDataRepo;
    private readonly cache: UserDataCache;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        redis: IRedisDatabase,
        logger: ILogger,
    ) {
        this.logger = logger.clone(TAG);
        this.userDataRepo = new UserDataRepo(this.logger);
        this.cache = new UserDataCache(redis, this.logger);
    }

    async getUserData(uid: number): Promise<Result<UserData | null, ApiError>> {
        const cached = await this.cache.get(uid);
        if (cached) {
            return ok(cached);
        }

        const resR = await this.userDataRepo.getUserData(this.databaseManager, uid);
        if (resR.isErr()) {
            this.logger.error(`Failed to load UserData for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        const userData = resR.value;
        if (!userData) {
            // Not cached: a missing uid is the uncommon case, and caching it would mean
            // having to invalidate on registration.
            this.logger.warn(`No user_data row for uid=${uid}`);
            return ok(null);
        }

        await this.cache.set(userData);
        return ok(userData);
    }

    async getUserDataBatch(uids: number[]): Promise<Result<Map<number, UserData>, ApiError>> {
        const unique = [...new Set(uids)];
        const found = await this.cache.getMany(unique);

        const missing = unique.filter(uid => !found.has(uid));
        if (missing.length === 0) {
            return ok(found);
        }

        const resR = await this.userDataRepo.getUserDataByUids(this.databaseManager, missing);
        if (resR.isErr()) {
            this.logger.error(`Failed to load UserData for ${missing.length} uids: ${resR.error.message}`);
            return err(resR.error);
        }

        for (const userData of resR.value) {
            found.set(userData.uid, userData);
            await this.cache.set(userData);
        }
        if (resR.value.length !== missing.length) {
            // Same reasoning as getUserData: a uid with no row is the uncommon case and
            // caching the absence would mean invalidating on registration.
            this.logger.warn(`No user_data row for ${missing.length - resR.value.length} of ${missing.length} requested uids`);
        }
        return ok(found);
    }

    async getUserDataByGuestName(guestName: string): Promise<Result<UserData | null, ApiError>> {
        // Not served from the cache: it is keyed by uid, and a guest_name lookup happens
        // at most once per request (resolving the target of an action), so the extra
        // index hit is cheaper than maintaining a second index in Redis.
        const resR = await this.userDataRepo.getUserDataByGuestName(this.databaseManager, guestName);
        if (resR.isErr()) {
            this.logger.error(`Failed to load UserData for guestName=${guestName}: ${resR.error.message}`);
            return err(resR.error);
        }

        const userData = resR.value;
        if (!userData) {
            this.logger.warn(`No user_data row for guestName=${guestName}`);
            return ok(null);
        }

        await this.cache.set(userData);
        return ok(userData);
    }

    async updateUserName(uid: number, userName: string): Promise<void> {
        const cached = await this.cache.get(uid);
        if (!cached) {
            // Nothing cached to go stale - the next lookup reads the new name anyway.
            return;
        }
        await this.cache.set({...cached, userName});
    }

    async invalidate(uid: number): Promise<void> {
        await this.cache.remove(uid);
    }
}
