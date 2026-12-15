import fs from "fs";
import path from "path";
import crypto from "crypto";
import {err, ok, Result} from "neverthrow";
import {ApiError, InputValidationError} from "../../types/Errors";
import {IAudioService} from "../IAudioService";
import {IDatabaseManager, ILogger} from "../index";
import {AudioConfig} from "../../types/AudioType";
import envConfig from "../EnvConfig";
import AudioConfigRepo from "./repo/AudioConfigRepo";

const TAG = '[AudioService]';

/**
 * Service for handling audio file operations
 */
export class AudioService implements IAudioService {
    private readonly audioDir: string;
    private readonly allowedExt = new Set(['.m4a']);
    private readonly logger: ILogger;
    private readonly database: IDatabaseManager;
    private readonly audioConfigRepo: AudioConfigRepo;
    private readonly hashIndex = new Map<string, { filePath: string; ext: string; fileName: string }>();

    constructor(logger: ILogger, database: IDatabaseManager) {
        this.audioDir = path.resolve(envConfig.audioPath);
        this.logger = logger.clone(TAG);
        this.database = database;
        this.audioConfigRepo = new AudioConfigRepo(logger);
        this.buildHashIndex();
    }

    getAudioFileByHash(hash: string): Result<{ filePath: string; ext: string; fileName: string }, ApiError> {
        if (!hash || hash.trim() === '') {
            return err(new InputValidationError('Hash is required'));
        }

        const entry = this.hashIndex.get(hash.trim().toLowerCase());
        if (!entry) {
            this.logger.warn(`No audio file found for hash: ${hash}`);
            return err(new InputValidationError('Audio file not found'));
        }

        return ok(entry);
    }

    /**
     * Get all audio configurations from the database
     * @returns Result containing array of AudioConfig or an error
     */
    async getAudioConfig(): Promise<Result<AudioConfig[], ApiError>> {
        this.logger.info("Fetching audio config from database");
        return await this.audioConfigRepo.getAllAudioConfig(this.database);
    }

    /**
     * Scans every audio type subdirectory once at startup and indexes each file
     * by the hash of its song name (file name without extension), so incoming
     * GET /audio/:hashName requests can be resolved with a plain map lookup.
     */
    private buildHashIndex(): void {
        try {
            const typeDirs = fs.readdirSync(this.audioDir, {withFileTypes: true})
                .filter(entry => entry.isDirectory());

            for (const typeDir of typeDirs) {
                const typePath = path.join(this.audioDir, typeDir.name);
                const files = fs.readdirSync(typePath, {withFileTypes: true})
                    .filter(entry => entry.isFile());

                for (const file of files) {
                    const ext = path.extname(file.name);
                    if (!this.allowedExt.has(ext)) {
                        continue;
                    }

                    const name = path.basename(file.name, ext);
                    const hash = this.hashSongName(name);
                    this.hashIndex.set(hash, {
                        filePath: path.join(typePath, file.name),
                        ext,
                        fileName: file.name,
                    });
                }
            }

            this.logger.info(`Audio hash index built: ${this.hashIndex.size} file(s) indexed`);
        } catch (error) {
            this.logger.error(`Failed to build audio hash index: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Simple, non-secret hash of a song name used purely as a stable cache-friendly
     * identifier - clients compute the same hash from the song name to build the URL.
     */
    private hashSongName(name: string): string {
        return crypto.createHash('sha256').update(name.trim().toLowerCase()).digest('hex');
    }
}
