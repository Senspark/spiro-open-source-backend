import {RedisClientType} from 'redis';
import {err, ok, Result} from "neverthrow";
import ILogger from "../../services/ILogger";
import IRedisDatabase, {
    IRedisField,
    IRedisHash,
    IRedisSet,
    IRedisSortedSet,
    MultipleFields,
    ScoredMember,
    SingleField
} from "../../services/IRedisDatabase";
import getRedisClient from "./Redis";
import {DatabaseError} from "../../types/Errors";

const K_OK = 'OK';
const DEFAULT_COMMAND_TIMEOUT = 5000; // 5 seconds

async function withTimeout<T>(
    promise: Promise<T>,
    operation: string,
    timeout: number = DEFAULT_COMMAND_TIMEOUT
): Promise<Result<T, DatabaseError>> {
    try {
        const result = await Promise.race([
            promise.then(value => ({success: true as const, value})),
            new Promise<{ success: false }>((resolve) =>
                setTimeout(() => resolve({success: false}), timeout)
            )
        ]);

        if (result.success) {
            return ok(result.value);
        } else {
            return err(new DatabaseError(`Redis operation '${operation}' timed out after ${timeout}ms`));
        }
    } catch (error) {
        return err(new DatabaseError(`Redis operation '${operation}' failed: ${error}`));
    }
}

export default class RedisDatabase implements IRedisDatabase {
    readonly fields: IRedisField;
    readonly sets: IRedisSet;
    readonly hashes: IRedisHash;
    readonly sortedSets: IRedisSortedSet;
    private readonly _redis: RedisClientType;
    private readonly _logger: ILogger;

    constructor(
        logger: ILogger,
        redisConnectionString: string,
    ) {
        this._logger = logger.clone('[REDIS]');
        this._redis = getRedisClient(redisConnectionString, this._logger);
        this.fields = new Field(this._redis);
        this.sets = new Set(this._redis);
        this.hashes = new Hash(this._redis, this._logger);
        this.sortedSets = new SortedSet(this._redis);
    }

    async testConnection(): Promise<boolean> {
        const result = await withTimeout(this._redis.ping(), 'PING', 2000);
        if (result.isErr()) {
            return false;
        }
        this._logger.info(`PING response: ${result.value}`);
        return result.value === 'PONG';
    }

    async getAllKeys(pattern: string): Promise<Result<string[], DatabaseError>> {
        return withTimeout(this._redis.KEYS(pattern), `KEYS ${pattern}`);
    }

    async delAllKeys(pattern: string): Promise<Result<void, DatabaseError>> {
        const keysResult = await this.getAllKeys(pattern);
        if (keysResult.isErr()) {
            return err(keysResult.error);
        }

        const keys = keysResult.value;
        if (keys.length === 0) {
            return ok(undefined);
        }

        return this.fields.mDel(keys);
    }
}

class Field implements IRedisField {
    constructor(
        private readonly _redis: RedisClientType
    ) {
    }

    async get(key: string): Promise<Result<string | null, DatabaseError>> {
        return withTimeout(this._redis.GET(key), `GET ${key}`);
    }

    async mGet(keys: string[]): Promise<Result<(string | null)[], DatabaseError>> {
        return withTimeout(this._redis.MGET(keys), `MGET ${keys.length} keys`);
    }

    async set(key: string, value: string): Promise<Result<boolean, DatabaseError>> {
        const result = await withTimeout(this._redis.SET(key, value), `SET ${key}`);
        return result.map(res => res === K_OK);
    }

    async setWithTTL(key: string, value: string, ttlSeconds: number): Promise<Result<boolean, DatabaseError>> {
        if (ttlSeconds <= 0) {
            return this.set(key, value);
        } else {
            const result = await withTimeout(
                this._redis.SET(key, value, {EX: ttlSeconds}),
                `SET ${key} EX ${ttlSeconds}`
            );
            return result.map(res => res === K_OK);
        }
    }

    async del(key: string): Promise<Result<void, DatabaseError>> {
        const result = await withTimeout(this._redis.DEL(key), `DEL ${key}`);
        return result.map(() => undefined);
    }

    async mDel(keys: string[]): Promise<Result<void, DatabaseError>> {
        const result = await withTimeout(this._redis.DEL(keys), `DEL ${keys.length} keys`);
        return result.map(() => undefined);
    }
}

class Set implements IRedisSet {
    constructor(
        private readonly _redis: RedisClientType
    ) {
    }

    async read(key: string): Promise<Result<string[], DatabaseError>> {
        return withTimeout(this._redis.sMembers(key), `SMEMBERS ${key}`);
    }

    async fieldExists(key: string, fieldName: string): Promise<Result<boolean, DatabaseError>> {
        return withTimeout(this._redis.sIsMember(key, fieldName), `SISMEMBER ${key} ${fieldName}`);
    }

    async add(key: string, values: string[]): Promise<Result<boolean, DatabaseError>> {
        const result = await withTimeout(this._redis.sAdd(key, values), `SADD ${key} ${values.length} values`);
        return result.map(memberAdded => memberAdded > 0);
    }

    async remove(key: string, values: string[]): Promise<Result<boolean, DatabaseError>> {
        const result = await withTimeout(this._redis.sRem(key, values), `SREM ${key} ${values.length} values`);
        return result.map(memberRemoved => memberRemoved > 0);
    }
}

/**
 * Redis spells unbounded score ranges '+inf'/'-inf'; a raw JS Infinity would stringify to
 * "Infinity" and be rejected, so every range bound goes through here.
 */
function toScoreBound(score: number): number | string {
    if (score === Number.POSITIVE_INFINITY) return '+inf';
    if (score === Number.NEGATIVE_INFINITY) return '-inf';
    return score;
}

class SortedSet implements IRedisSortedSet {
    constructor(
        private readonly _redis: RedisClientType
    ) {
    }

    async add(key: string, members: ScoredMember[]): Promise<Result<number, DatabaseError>> {
        if (members.length === 0) {
            return ok(0);
        }
        return withTimeout(this._redis.zAdd(key, members), `ZADD ${key} ${members.length} members`);
    }

    async remove(key: string, members: string[]): Promise<Result<number, DatabaseError>> {
        if (members.length === 0) {
            return ok(0);
        }
        return withTimeout(this._redis.zRem(key, members), `ZREM ${key} ${members.length} members`);
    }

    async rangeByScore(key: string, minScore: number, maxScore: number): Promise<Result<string[], DatabaseError>> {
        return withTimeout(
            this._redis.zRangeByScore(key, toScoreBound(minScore), toScoreBound(maxScore)),
            `ZRANGEBYSCORE ${key} ${minScore} ${maxScore}`
        );
    }

    async rangeByScoreWithScores(key: string, minScore: number, maxScore: number): Promise<Result<ScoredMember[], DatabaseError>> {
        const result = await withTimeout(
            this._redis.zRangeByScoreWithScores(key, toScoreBound(minScore), toScoreBound(maxScore)),
            `ZRANGEBYSCORE ${key} ${minScore} ${maxScore} WITHSCORES`
        );
        return result.map(entries => entries.map(e => ({value: e.value, score: e.score})));
    }

    async countByScore(key: string, minScore: number, maxScore: number): Promise<Result<number, DatabaseError>> {
        return withTimeout(
            this._redis.zCount(key, toScoreBound(minScore), toScoreBound(maxScore)),
            `ZCOUNT ${key} ${minScore} ${maxScore}`
        );
    }

    async removeByScore(key: string, minScore: number, maxScore: number): Promise<Result<number, DatabaseError>> {
        return withTimeout(
            this._redis.zRemRangeByScore(key, toScoreBound(minScore), toScoreBound(maxScore)),
            `ZREMRANGEBYSCORE ${key} ${minScore} ${maxScore}`
        );
    }

    async score(key: string, member: string): Promise<Result<number | null, DatabaseError>> {
        return withTimeout(this._redis.zScore(key, member), `ZSCORE ${key} ${member}`);
    }
}

class Hash implements IRedisHash {
    constructor(
        private readonly _redis: RedisClientType,
        private readonly _logger: ILogger
    ) {
    }

    async read(key: string): Promise<Result<MultipleFields, DatabaseError>> {
        const result = await withTimeout(this._redis.HGETALL(key), `HGETALL ${key}`);
        return result.map(fieldsValues => new Map<string, string>(Object.entries(fieldsValues)));
    }

    async fieldNames(key: string): Promise<Result<string[], DatabaseError>> {
        return withTimeout(this._redis.HKEYS(key), `HKEYS ${key}`);
    }

    async readFields(key: string, fieldsNames: string[]): Promise<Result<(string | undefined)[], DatabaseError>> {
        const result = await withTimeout(
            this._redis.HMGET(key, fieldsNames),
            `HMGET ${key} ${fieldsNames.length} fields`
        );
        return result.map(values =>
            values.map(e => {
                if (!e || e === "null") {
                    return undefined;
                }
                return e;
            })
        );
    }

    async readField(key: string, fieldName: string): Promise<Result<string | undefined, DatabaseError>> {
        const results = await this.readFields(key, [fieldName]);
        if (results.isErr()) {
            return err(results.error);
        }

        const values = results.value;
        if (values.length === 0) {
            return ok(undefined);
        }
        return ok(values[0]);
    }

    async add(key: string, fieldsValues: SingleField | MultipleFields): Promise<Result<boolean, DatabaseError>> {
        return this.addWithTTL(key, fieldsValues, 0);
    }

    async addWithTTL(key: string, fieldsValues: SingleField | MultipleFields, ttlSeconds: number): Promise<Result<boolean, DatabaseError>> {
        let memberAddedResult: Result<number, DatabaseError>;
        let fieldsKeys: string | string[];

        if (fieldsValues instanceof Map) {
            memberAddedResult = await withTimeout(
                this._redis.HSET(key, fieldsValues),
                `HSET ${key} ${fieldsValues.size} fields`
            );
            fieldsKeys = Array.from(fieldsValues.keys());
        } else {
            const [fieldKey, fieldValue] = fieldsValues;
            memberAddedResult = await withTimeout(
                this._redis.HSET(key, fieldKey, fieldValue),
                `HSET ${key} ${fieldKey}`
            );
            fieldsKeys = fieldKey;
        }

        if (memberAddedResult.isErr()) {
            return err(memberAddedResult.error);
        }

        if (ttlSeconds > 0) {
            const expireResult = await withTimeout(
                this._redis.HEXPIRE(key, fieldsKeys, ttlSeconds),
                `HEXPIRE ${key}`
            );
            if (expireResult.isErr()) {
                return err(expireResult.error);
            }
        }

        // HSET's reply is the count of *new* fields created, not updated ones, so
        // fields that already existed would otherwise make this look like a failure.
        return ok(true);
    }

    async setTTL(key: string, fields: string[], ttlSeconds: number): Promise<Result<boolean, DatabaseError>> {
        const result = await withTimeout(
            this._redis.HEXPIRE(key, fields, ttlSeconds),
            `HEXPIRE ${key} ${fields.length} fields`
        );
        return result.map(changed => changed.length > 0);
    }

    async remove(key: string, fieldsNames: string[]): Promise<Result<boolean, DatabaseError>> {
        const result = await withTimeout(
            this._redis.HDEL(key, fieldsNames),
            `HDEL ${key} ${fieldsNames.length} fields`
        );
        return result.map(memberRemoved => memberRemoved > 0);
    }
}