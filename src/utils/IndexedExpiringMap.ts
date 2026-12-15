/**
 * A generic Map with automatic TTL expiration and support for secondary key indexing.
 * Stores values with a primary key and optionally indexes them by a secondary key.
 * Automatically removes expired entries based on TTL.
 *
 * @template PK - Primary key type
 * @template V - Value type
 * @template SK - Secondary key type (optional)
 */
export class IndexedExpiringMap<PK, V, SK = never> {
    private readonly primaryStorage = new Map<PK, { value: V; expiresAt: number }>();
    private readonly secondaryIndex = new Map<SK, PK>();
    private readonly ttlMs: number;
    private cleanupTimer: NodeJS.Timeout | null = null;
    private readonly cleanupIntervalMs: number;
    private onExpiration?: (key: PK, value: V) => void;

    /**
     * @param ttlMs - Time to live in milliseconds (default: 15 minutes)
     * @param cleanupIntervalMs - Cleanup interval in milliseconds (default: 1 minute)
     * @param onExpiration - Optional callback function called when entries expire
     */
    constructor(ttlMs: number = 15 * 60 * 1000, cleanupIntervalMs: number = 60 * 1000, onExpiration?: (key: PK, value: V) => void) {
        this.ttlMs = ttlMs;
        this.cleanupIntervalMs = cleanupIntervalMs;
        this.onExpiration = onExpiration;
        this.startCleanupTimer();
    }

    /**
     * Get the number of entries
     */
    get size(): number {
        return this.primaryStorage.size;
    }

    /**
     * Store a value with primary key and optional secondary key
     */
    set(primaryKey: PK, value: V, secondaryKey?: SK): void {
        // Remove old secondary index if updating existing entry
        const existing = this.primaryStorage.get(primaryKey);
        if (existing) {
            // Find and remove old secondary index
            for (const [sk, pk] of this.secondaryIndex.entries()) {
                if (pk === primaryKey) {
                    this.secondaryIndex.delete(sk);
                    break;
                }
            }
        }

        // Store with expiration time
        const expiresAt = this.getNow() + this.ttlMs;
        this.primaryStorage.set(primaryKey, {value, expiresAt});

        // Add secondary index if provided
        if (secondaryKey !== undefined) {
            this.secondaryIndex.set(secondaryKey, primaryKey);
        }
    }

    /**
     * Retrieve value by primary key
     */
    get(primaryKey: PK): V | undefined {
        const entry = this.primaryStorage.get(primaryKey);
        if (!entry) {
            return undefined;
        }

        // Check if expired
        if (this.getNow() > entry.expiresAt) {
            this.delete(primaryKey);
            return undefined;
        }

        // Refresh TTL on access
        entry.expiresAt = this.getNow() + this.ttlMs;
        return entry.value;
    }

    /**
     * Retrieve value by secondary key
     */
    getBySecondary(secondaryKey: SK): V | undefined {
        const primaryKey = this.secondaryIndex.get(secondaryKey);
        if (primaryKey === undefined) {
            return undefined;
        }
        return this.get(primaryKey);
    }

    /**
     * Delete entry by primary key
     *
     * @param primaryKey - key to remove
     * @param notify - whether to run the expiration callback (default true). Pass false when
     *                 the caller has already handled the removal itself, so the callback
     *                 doesn't duplicate that work.
     */
    delete(primaryKey: PK, notify: boolean = true): boolean {
        // Get the value before deletion for callback
        const entry = this.primaryStorage.get(primaryKey);

        // Remove from secondary index
        for (const [sk, pk] of this.secondaryIndex.entries()) {
            if (pk === primaryKey) {
                this.secondaryIndex.delete(sk);
                break;
            }
        }

        // Remove from primary storage
        const deleted = this.primaryStorage.delete(primaryKey);

        // Call expiration callback if entry existed and callback is set
        if (deleted && entry && notify && this.onExpiration) {
            this.onExpiration(primaryKey, entry.value);
        }

        return deleted;
    }

    /**
     * Primary keys of all non-expired entries
     */
    keys(): PK[] {
        const now = this.getNow();
        const keys: PK[] = [];
        for (const [key, entry] of this.primaryStorage.entries()) {
            if (now <= entry.expiresAt) {
                keys.push(key);
            }
        }
        return keys;
    }

    /**
     * Clear all entries
     */
    clear(): void {
        this.primaryStorage.clear();
        this.secondaryIndex.clear();
    }

    /**
     * Check if primary key exists
     */
    has(primaryKey: PK): boolean {
        const entry = this.primaryStorage.get(primaryKey);
        if (!entry) {
            return false;
        }
        if (this.getNow() > entry.expiresAt) {
            this.delete(primaryKey);
            return false;
        }
        return true;
    }

    /**
     * Check if secondary key exists
     */
    hasSecondary(secondaryKey: SK): boolean {
        const primaryKey = this.secondaryIndex.get(secondaryKey);
        if (primaryKey === undefined) {
            return false;
        }
        return this.has(primaryKey);
    }

    /**
     * Destroy the map and stop cleanup timer
     */
    destroy(): void {
        this.stopCleanupTimer();
        this.clear();
    }

    /**
     * Clean up expired entries
     */
    private cleanup(): void {
        const now = this.getNow();
        const expiredEntries: { key: PK; value: V }[] = [];

        for (const [key, entry] of this.primaryStorage.entries()) {
            if (now > entry.expiresAt) {
                expiredEntries.push({key, value: entry.value});
            }
        }

        for (const {key, value} of expiredEntries) {
            // Remove from secondary index
            for (const [sk, pk] of this.secondaryIndex.entries()) {
                if (pk === key) {
                    this.secondaryIndex.delete(sk);
                    break;
                }
            }

            // Remove from primary storage
            this.primaryStorage.delete(key);

            // Call expiration callback
            if (this.onExpiration) {
                this.onExpiration(key, value);
            }
        }
    }

    /**
     * Start the cleanup timer
     */
    private startCleanupTimer(): void {
        this.stopCleanupTimer();
        this.cleanupTimer = setInterval(() => {
            this.cleanup();
        }, this.cleanupIntervalMs);
    }

    /**
     * Stop the cleanup timer
     */
    private stopCleanupTimer(): void {
        if (this.cleanupTimer) {
            clearInterval(this.cleanupTimer);
            this.cleanupTimer = null;
        }
    }

    /**
     * Get current timestamp - abstracted for testability
     */
    private getNow(): number {
        return Date.now();
    }
}