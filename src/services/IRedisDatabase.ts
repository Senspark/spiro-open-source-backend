import {Result} from "neverthrow";
import {DatabaseError} from "../types/Errors";

export default interface IRedisDatabase {
    fields: IRedisField;
    sets: IRedisSet;
    hashes: IRedisHash;
    sortedSets: IRedisSortedSet;

    testConnection(): Promise<boolean>;

    getAllKeys(pattern: string): Promise<Result<string[], DatabaseError>>;

    delAllKeys(pattern: string): Promise<Result<void, DatabaseError>>;
}

export interface IRedisField {
    get(key: string): Promise<Result<string | null, DatabaseError>>;

    mGet(keys: string[]): Promise<Result<(string | null)[], DatabaseError>>;

    set(key: string, value: string): Promise<Result<boolean, DatabaseError>>;

    setWithTTL(key: string, value: string, ttlSeconds: number): Promise<Result<boolean, DatabaseError>>;

    del(key: string): Promise<Result<void, DatabaseError>>;

    mDel(keys: string[]): Promise<Result<void, DatabaseError>>;
}

export interface IRedisSet {
    read(key: string): Promise<Result<string[], DatabaseError>>;

    fieldExists(key: string, fieldName: string): Promise<Result<boolean, DatabaseError>>;

    add(key: string, values: string[]): Promise<Result<boolean, DatabaseError>>;

    remove(key: string, values: string[]): Promise<Result<boolean, DatabaseError>>;
}

export interface IRedisHash {
    read(key: string): Promise<Result<MultipleFields, DatabaseError>>;

    /**
     * Field names only (HKEYS) - for "does this key hold anything?" / "refresh every field's TTL"
     * without paying to transfer the values.
     */
    fieldNames(key: string): Promise<Result<string[], DatabaseError>>;

    readFields(key: string, fieldsNames: string[]): Promise<Result<(string | undefined)[], DatabaseError>>;

    readField(key: string, fieldName: string): Promise<Result<string | undefined, DatabaseError>>;

    add(key: string, fieldsValues: SingleField | MultipleFields): Promise<Result<boolean, DatabaseError>>;

    addWithTTL(key: string, fieldsValues: SingleField | MultipleFields, ttlSeconds: number): Promise<Result<boolean, DatabaseError>>;

    setTTL(key: string, fields: string[], ttlSeconds: number): Promise<Result<boolean, DatabaseError>>;

    remove(key: string, fieldsNames: string[]): Promise<Result<boolean, DatabaseError>>;
}

export interface IRedisSortedSet {
    /** Add/update members. Returns the number of *new* members added. */
    add(key: string, members: ScoredMember[]): Promise<Result<number, DatabaseError>>;

    /** Remove members by value. Returns the number of members removed. */
    remove(key: string, members: string[]): Promise<Result<number, DatabaseError>>;

    /** Members whose score is within [minScore, maxScore], ascending by score. */
    rangeByScore(key: string, minScore: number, maxScore: number): Promise<Result<string[], DatabaseError>>;

    /** Same as rangeByScore but keeps the score alongside each member. */
    rangeByScoreWithScores(key: string, minScore: number, maxScore: number): Promise<Result<ScoredMember[], DatabaseError>>;

    /** Number of members whose score is within [minScore, maxScore]. */
    countByScore(key: string, minScore: number, maxScore: number): Promise<Result<number, DatabaseError>>;

    /** Drop every member whose score is within [minScore, maxScore]. Returns how many were removed. */
    removeByScore(key: string, minScore: number, maxScore: number): Promise<Result<number, DatabaseError>>;

    /** Score of a single member, or null when the member is not in the set. */
    score(key: string, member: string): Promise<Result<number | null, DatabaseError>>;
}

export type SingleField = [fieldKey: string, fieldValue: string];
export type MultipleFields = Map<string, string>;
export type ScoredMember = { value: string, score: number };