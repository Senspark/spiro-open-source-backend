import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import IAvatarService from "../IAvatarService";
import IRedisDatabase from "../IRedisDatabase";
import UserAvatarRepo from "./repo/UserAvatarRepo";
import AvatarCache from "./AvatarCache";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {Avatar} from "../../types/AvatarType";


export default class AvatarService implements IAvatarService {
    private readonly logger: ILogger;
    private readonly userAvatarRepo: UserAvatarRepo;
    private readonly avatarCache: AvatarCache;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        redis: IRedisDatabase,
        logger: ILogger,
    ) {
        this.logger = logger.clone("[AvatarService]");
        this.userAvatarRepo = new UserAvatarRepo(this.logger);
        this.avatarCache = new AvatarCache(redis, this.logger);
    }

    /**
     * Warm up the avatar cache from the database. Call once on server startup so
     * cached avatars are available before the first push/pull request for a user.
     */
    async initialize(): Promise<boolean> {
        this.logger.info(`Warming up avatar cache from database`);

        const resR = await this.userAvatarRepo.getAllAvatars(this.databaseManager);
        if (resR.isErr()) {
            this.logger.error(`Failed to load avatars for cache warm-up: ${resR.error.message}`);
            return false;
        }

        const entries = new Map<number, string>();
        for (const {uid, avatar} of resR.value) {
            entries.set(uid, [
                avatar.body,
                avatar.glasses,
                avatar.beard,
                avatar.emotion,
                avatar.hair,
                avatar.hat,
                avatar.clothesColor,
                avatar.skinColor,
                avatar.beardColor,
                avatar.hairColor,
                avatar.hatColor,
                avatar.glassesColor,
                avatar.backgroundColor,
                avatar.eyeColor,
                avatar.background,
            ].join('-'));
        }

        const success = await this.avatarCache.cacheAvatars(entries);
        if (!success) {
            this.logger.error(`Failed to warm up avatar cache`);
            return false;
        }

        this.logger.info(`Avatar cache warmed up with ${entries.size} entries`);
        return true;
    }

    async getAvatar(uid: number, userName: string): Promise<Result<string | null, ApiError>> {
        this.logger.info(`Getting avatar for uid: ${uid}`);

        const resR = await this.userAvatarRepo.getAvatar(this.databaseManager, uid);
        if (resR.isErr()) {
            return err(resR.error);
        }

        const avatar: Avatar | null = resR.value === null ? null : resR.value;

        if (avatar === null) {
            this.logger.info(`No existing avatar found, returning default values for uid: ${uid}`);
            return ok(avatar);
        }

        const avatarString = [
            avatar.body,
            avatar.glasses,
            avatar.beard,
            avatar.emotion,
            avatar.hair,
            avatar.hat,
            avatar.clothesColor,
            avatar.skinColor,
            avatar.beardColor,
            avatar.hairColor,
            avatar.hatColor,
            avatar.glassesColor,
            avatar.backgroundColor,
            avatar.eyeColor,
            avatar.background,
        ].join('-');

        // Cache the result
        await this.avatarCache.cacheAvatar(uid, avatarString);

        return ok(avatarString);
    }

    async pushAvatar(uid: number, userName: string, avatar: Avatar): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing avatar for uid: ${uid}, data: ${JSON.stringify(avatar)}`);

        const resR = await this.userAvatarRepo.pushAvatar(this.databaseManager, uid, avatar);
        if (resR.isErr()) {
            return err(resR.error);
        }

        // Cache the new avatar string before returning
        const avatarString = [
            avatar.body,
            avatar.glasses,
            avatar.beard,
            avatar.emotion,
            avatar.hair,
            avatar.hat,
            avatar.clothesColor,
            avatar.skinColor,
            avatar.beardColor,
            avatar.hairColor,
            avatar.hatColor,
            avatar.glassesColor,
            avatar.backgroundColor,
            avatar.eyeColor,
            avatar.background,
        ].join('-');

        await this.avatarCache.cacheAvatar(uid, avatarString);

        this.logger.info(`Successfully pushed avatar for uid: ${uid}`);
        return ok(true);
    }

    async getCachedAvatar(uid: number): Promise<string | null> {
        return await this.avatarCache.getCacheAvatar(uid);
    }

    async getAvatarsBatch(uids: number[]): Promise<Result<Map<number, string | null>, ApiError>> {
        const unique = [...new Set(uids)];
        const avatars = new Map<number, string | null>();
        if (unique.length === 0) {
            return ok(avatars);
        }

        const cached = await this.avatarCache.getCacheAvatars(unique);
        const misses: number[] = [];
        for (const uid of unique) {
            const avatarString = cached.get(uid);
            if (avatarString === undefined) {
                misses.push(uid);
            } else {
                avatars.set(uid, avatarString);
            }
        }
        if (misses.length === 0) {
            return ok(avatars);
        }

        const resR = await this.userAvatarRepo.getAvatars(this.databaseManager, misses);
        if (resR.isErr()) {
            return err(resR.error);
        }

        const found = new Map<number, string>();
        for (const {uid, avatar} of resR.value) {
            found.set(uid, [
                avatar.body,
                avatar.glasses,
                avatar.beard,
                avatar.emotion,
                avatar.hair,
                avatar.hat,
                avatar.clothesColor,
                avatar.skinColor,
                avatar.beardColor,
                avatar.hairColor,
                avatar.hatColor,
                avatar.glassesColor,
                avatar.backgroundColor,
                avatar.eyeColor,
                avatar.background,
            ].join('-'));
        }
        await this.avatarCache.cacheAvatars(found);

        for (const uid of misses) {
            avatars.set(uid, found.get(uid) ?? null);
        }
        return ok(avatars);
    }
}
