import ILogger from "../../ILogger";
import {IQueryExecutor} from "../../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {AudioConfig, AudioMode} from "../../../types/AudioType";


export default class AudioConfigRepo {
    private readonly logger: ILogger;
    private cachedAudioConfigs: AudioConfig[] | null = null;

    constructor(logger: ILogger) {
        this.logger = logger.clone("[AudioConfigRepo]");
    }

    async getAllAudioConfig(executor: IQueryExecutor): Promise<Result<AudioConfig[], ApiError>> {
        if (this.cachedAudioConfigs !== null) {
            this.logger.info(`Returning ${this.cachedAudioConfigs.length} audio configs from cache`);
            return ok(this.cachedAudioConfigs);
        }

        this.logger.info("Loading audio configuration from database");
        const sql = `SELECT id, key, display_name, mode, secondary_mode, duration, size, tempo FROM config_audio ORDER BY id;`;
        const resR = await executor.query(sql, []);

        if (resR.isErr()) {
            this.logger.error(`Failed to load config_audio: ${resR.error.message}`);
            return err(resR.error);
        }

        const rows = resR.value.rows as any[];
        const audioConfigs: AudioConfig[] = [];

        for (const row of rows) {
            try {
                const config: AudioConfig = {
                    id: row.id,
                    key: row.key,
                    display_name: row.display_name,
                    mode: row.mode as AudioMode,
                    secondary_mode: row.secondary_mode ? row.secondary_mode as AudioMode : null,
                    duration: row.duration ?? null,
                    size: row.size ?? null,
                    tempo: row.tempo ?? null,
                };
                audioConfigs.push(config);
            } catch (e) {
                this.logger.error(`Error parsing audio config row: ${JSON.stringify(row)}, error: ${e}`);
            }
        }

        this.logger.info(`Loaded ${audioConfigs.length} audio configs from database`);
        this.cachedAudioConfigs = audioConfigs;
        return ok(audioConfigs);
    }
}

