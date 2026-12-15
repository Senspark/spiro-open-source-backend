import {Request, Response} from "express";
import fs from "fs";
import {IAudioService, IDatabaseManager, ILogger} from "../services";
import {ErrorCode} from "../middlewares/ApiResponse";
import {InputValidationError} from "../types/Errors";
import {AudioService} from "../services/impl/AudioService";

const TAG = '[AH]';

export default class AudioHandler {
    private readonly logger: ILogger;
    private readonly isProd: boolean;
    private readonly audioService: IAudioService;

    constructor(logger: ILogger, database: IDatabaseManager, isProd: boolean) {
        this.isProd = isProd;
        this.logger = logger.clone(TAG);
        this.audioService = new AudioService(this.logger, database);
    }

    /**
     * Download audio file by the hash of its song name, e.g. GET /audio/:hashName
     * - No signature/auth check - this is a public, cacheable endpoint by design
     * - Cache-Control is set to cache forever so Cloudflare (or any CDN) can cache the response
     * - The hash -> file mapping is built once at startup (see AudioService.buildHashIndex)
     */
    downloadAudioByHash = async (req: Request, res: Response) => {
        try {
            const hashName = req.params.hashName;
            if (typeof hashName !== 'string' || hashName.trim() === '') {
                return res.sendApiError(new InputValidationError('Hash name is required'));
            }

            const fileResult = this.audioService.getAudioFileByHash(hashName);
            if (fileResult.isErr()) {
                this.logger.warn(`Failed to resolve audio by hash '${hashName}': ${fileResult.error.message}`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    fileResult.error.message
                );
            }

            const {filePath, ext, fileName} = fileResult.value;
            const stat = fs.statSync(filePath);

            res.setHeader('Content-Type', this.getMimeType(ext));
            res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
            // res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Length', stat.size);

            const readStream = fs.createReadStream(filePath);
            const handleStreamError = (err: unknown) => {
                this.logger.error(`Stream error for hash ${hashName}: ${err instanceof Error ? err.message : String(err)}`);
                if (!res.headersSent) {
                    res.sendServerError(ErrorCode.INTERNAL_ERROR);
                } else {
                    res.end();
                }
            };
            readStream.on('error', handleStreamError);
            readStream.pipe(res);
            this.logger.info(`Audio file served by hash: ${hashName} -> ${fileName}`);
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing audio download by hash: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * Get all audio configurations from database
     * Returns list of available audio files with metadata
     */
    getConfig = async (req: Request, res: Response) => {
        try {
            this.logger.info("Fetching audio config");

            const configResult = await this.audioService.getAudioConfig();

            if (configResult.isErr()) {
                this.logger.error(`Failed to fetch audio config: ${configResult.error.message}`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR);
            }

            const audioConfigs = configResult.value;
            this.logger.info(`Successfully fetched ${audioConfigs.length} audio configs`);

            return res.sendSuccess(audioConfigs);
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error fetching audio config: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * Get MIME type for a file extension
     * @param ext The file extension (with dot, e.g., '.m4a')
     * @returns The MIME type as a string
     */
    getMimeType(ext: string): string {
        switch (ext) {
            case '.m4a':
                return 'audio/mp4';
            default:
                return 'application/octet-stream';
        }
    }
}
