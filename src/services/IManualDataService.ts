import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {ManualData} from "../data/ManualData";

export default interface IManualDataService {
    getManualData(uid: number): Promise<Result<ManualData | null, ApiError>>;

    pushManualData(uid: number, data: ManualData): Promise<Result<boolean, ApiError>>;
}
