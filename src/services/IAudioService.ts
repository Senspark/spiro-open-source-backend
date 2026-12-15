import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {AudioConfig} from "../types/AudioType";

/**
 * Interface for managing audio file operations
 */
export interface IAudioService {
    /**
     * Get all audio configurations from the database
     * @returns Result containing array of AudioConfig or an error
     */
    getAudioConfig(): Promise<Result<AudioConfig[], ApiError>>;

    /**
     * Looks up an audio file by the hash of its song name (no extension).
     * The hash index is built once at startup from the files on disk.
     * @param hash The hex-encoded hash of the song name, as computed by the client
     * @returns A Result containing the resolved file path/extension/fileName or an error
     */
    getAudioFileByHash(hash: string): Result<{ filePath: string; ext: string; fileName: string }, ApiError>;
}
