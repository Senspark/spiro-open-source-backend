import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";
import {Tutorial} from "../../../types/TutorialType";

export default class UserTutorialRepo {
    constructor(private readonly logger: ILogger) {
    }

    async getTutorial(executor: IQueryExecutor, uid: number): Promise<Result<Tutorial | null, ApiError>> {
        const sql = `SELECT tutorial_main_state, fusion_tutorial_main_state, walking_tutorial_state, starcore_tutorial_state, kcal_tutorial_state
                     FROM user_tutorial
                     WHERE uid = $1;`;

        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get tutorial for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        if (resR.value.rows.length === 0) {
            this.logger.info(`No tutorial data found for uid: ${uid}`);
            return ok(null);
        }

        const row = resR.value.rows[0] as any;
        const tutorial: Tutorial = {
            tutorialMainState: Number(row.tutorial_main_state),
            fusionTutorialMainState: Number(row.fusion_tutorial_main_state),
            walkingTutorialState: Number(row.walking_tutorial_state),
            starCoreTutorialState: Number(row.starcore_tutorial_state),
            kcalTutorialState: Number(row.kcal_tutorial_state),
        };

        this.logger.info(`Retrieved tutorial for uid ${uid}`);
        return ok(tutorial);
    }

    async pushTutorial(executor: IQueryExecutor, uid: number, tutorial: Tutorial): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing tutorial for uid: ${uid}`);

        const sql = `INSERT INTO user_tutorial (uid, tutorial_main_state, fusion_tutorial_main_state, walking_tutorial_state, starcore_tutorial_state, kcal_tutorial_state)
                     VALUES ($1, $2, $3, $4, $5, $6)
                     ON CONFLICT (uid) DO UPDATE
                         SET tutorial_main_state        = GREATEST(user_tutorial.tutorial_main_state, EXCLUDED.tutorial_main_state),
                             fusion_tutorial_main_state = GREATEST(user_tutorial.fusion_tutorial_main_state, EXCLUDED.fusion_tutorial_main_state),
                             walking_tutorial_state     = GREATEST(user_tutorial.walking_tutorial_state, EXCLUDED.walking_tutorial_state),
                             starcore_tutorial_state    = GREATEST(user_tutorial.starcore_tutorial_state, EXCLUDED.starcore_tutorial_state),
                             kcal_tutorial_state        = GREATEST(user_tutorial.kcal_tutorial_state, EXCLUDED.kcal_tutorial_state);`;

        const resR = await executor.query(sql, [
            uid,
            tutorial.tutorialMainState,
            tutorial.fusionTutorialMainState,
            tutorial.walkingTutorialState,
            tutorial.starCoreTutorialState,
            tutorial.kcalTutorialState ?? 0,
        ]);

        if (resR.isErr()) {
            this.logger.error(`Failed to push tutorial for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(true);
    }
}