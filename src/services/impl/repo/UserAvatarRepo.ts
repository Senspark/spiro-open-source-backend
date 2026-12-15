import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";
import {Avatar} from "../../../types/AvatarType";

export default class UserAvatarRepo {
    constructor(private readonly logger: ILogger) {
    }

    async getAvatar(executor: IQueryExecutor, uid: number): Promise<Result<Avatar | null, ApiError>> {
        const sql = `SELECT body,
                            glasses,
                            beard,
                            emotion,
                            hair,
                            hat,
                            clothes_color,
                            skin_color,
                            beard_color,
                            hair_color,
                            hat_color,
                            glasses_color,
                            background_color,
                            eye_color,
                            background
                     FROM user_avatar
                     WHERE uid = $1;`;

        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get avatar for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        if (resR.value.rows.length === 0) {
            this.logger.info(`No avatar data found for uid: ${uid}`);
            return ok(null);
        }

        const row = resR.value.rows[0] as any;
        const avatar: Avatar = {
            body: Number(row.body),
            glasses: Number(row.glasses),
            beard: Number(row.beard),
            emotion: Number(row.emotion),
            hair: Number(row.hair),
            hat: Number(row.hat),
            clothesColor: row.clothes_color,
            skinColor: row.skin_color,
            beardColor: row.beard_color,
            hairColor: row.hair_color,
            hatColor: row.hat_color,
            glassesColor: row.glasses_color,
            backgroundColor: row.background_color,
            eyeColor: row.eye_color,
            background: Number(row.background),
        };

        this.logger.info(`Retrieved avatar for uid ${uid}`);
        return ok(avatar);
    }

    /**
     * Avatars of many users in one query. A uid with no saved avatar is simply absent from
     * the result.
     */
    async getAvatars(executor: IQueryExecutor, uids: number[]): Promise<Result<{ uid: number, avatar: Avatar }[], ApiError>> {
        if (uids.length === 0) {
            return ok([]);
        }

        const sql = `SELECT uid,
                            body,
                            glasses,
                            beard,
                            emotion,
                            hair,
                            hat,
                            clothes_color,
                            skin_color,
                            beard_color,
                            hair_color,
                            hat_color,
                            glasses_color,
                            background_color,
                            eye_color,
                            background
                     FROM user_avatar
                     WHERE uid = ANY($1);`;

        const resR = await executor.query(sql, [uids]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get avatars for ${uids.length} uids: ${resR.error.message}`);
            return err(resR.error);
        }

        const entries = resR.value.rows.map((row: any) => ({
            uid: Number(row.uid),
            avatar: {
                body: Number(row.body),
                glasses: Number(row.glasses),
                beard: Number(row.beard),
                emotion: Number(row.emotion),
                hair: Number(row.hair),
                hat: Number(row.hat),
                clothesColor: row.clothes_color,
                skinColor: row.skin_color,
                beardColor: row.beard_color,
                hairColor: row.hair_color,
                hatColor: row.hat_color,
                glassesColor: row.glasses_color,
                backgroundColor: row.background_color,
                eyeColor: row.eye_color,
                background: Number(row.background),
            } as Avatar,
        }));

        return ok(entries);
    }

    async getAllAvatars(executor: IQueryExecutor): Promise<Result<{ uid: number, avatar: Avatar }[], ApiError>> {
        const sql = `SELECT uid,
                            body,
                            glasses,
                            beard,
                            emotion,
                            hair,
                            hat,
                            clothes_color,
                            skin_color,
                            beard_color,
                            hair_color,
                            hat_color,
                            glasses_color,
                            background_color,
                            eye_color,
                            background
                     FROM user_avatar;`;

        const resR = await executor.query(sql, []);
        if (resR.isErr()) {
            this.logger.error(`Failed to get all avatars: ${resR.error.message}`);
            return err(resR.error);
        }

        const entries = resR.value.rows.map((row: any) => ({
            uid: Number(row.uid),
            avatar: {
                body: Number(row.body),
                glasses: Number(row.glasses),
                beard: Number(row.beard),
                emotion: Number(row.emotion),
                hair: Number(row.hair),
                hat: Number(row.hat),
                clothesColor: row.clothes_color,
                skinColor: row.skin_color,
                beardColor: row.beard_color,
                hairColor: row.hair_color,
                hatColor: row.hat_color,
                glassesColor: row.glasses_color,
                backgroundColor: row.background_color,
                eyeColor: row.eye_color,
                background: Number(row.background),
            } as Avatar,
        }));

        this.logger.info(`Retrieved ${entries.length} avatars for cache warm-up`);
        return ok(entries);
    }

    async pushAvatar(executor: IQueryExecutor, uid: number, avatar: Avatar): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing avatar for uid: ${uid}`);

        const sql = `INSERT INTO user_avatar (uid, body, glasses, beard, emotion, hair, hat,
                                              clothes_color, skin_color, beard_color, hair_color, hat_color, glasses_color,
                                              background_color, eye_color, background)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                     ON CONFLICT (uid) DO UPDATE
                         SET body             = EXCLUDED.body,
                             glasses          = EXCLUDED.glasses,
                             beard            = EXCLUDED.beard,
                             emotion          = EXCLUDED.emotion,
                             hair             = EXCLUDED.hair,
                             hat              = EXCLUDED.hat,
                             clothes_color    = EXCLUDED.clothes_color,
                             skin_color       = EXCLUDED.skin_color,
                             beard_color      = EXCLUDED.beard_color,
                             hair_color       = EXCLUDED.hair_color,
                             hat_color        = EXCLUDED.hat_color,
                             glasses_color    = EXCLUDED.glasses_color,
                             background_color = EXCLUDED.background_color,
                             eye_color        = EXCLUDED.eye_color,
                             background       = EXCLUDED.background;`;

        const resR = await executor.query(sql, [
            uid,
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
        ]);

        if (resR.isErr()) {
            this.logger.error(`Failed to push avatar for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(true);
    }
}

