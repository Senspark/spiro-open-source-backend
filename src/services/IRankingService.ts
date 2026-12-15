import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {Leaderboard, LeaderboardLifetime} from "../data/RankingData";


export default interface IRankingService {
    initialize(): Promise<boolean>;

    updateRanking(uid: number, userName: string, starCore: number): Promise<Result<boolean, ApiError>>;

    getLeaderboard(uid: number): Promise<Result<Leaderboard, ApiError>>;

    getLeaderboardLifetime(uid: number): Promise<Result<LeaderboardLifetime, ApiError>>;
}
