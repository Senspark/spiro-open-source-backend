import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {DailyData} from "../data/DailyData";

export default interface IDailyDataService {
    getDailyData(uid: number): Promise<Result<DailyData | null, ApiError>>;

    pushDailyData(uid: number, data: DailyData): Promise<Result<boolean, ApiError>>;
}