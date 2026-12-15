import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {BugReportInput} from "../types/BugReport";

export default interface IBugReportService {
    submitBugReport(report: BugReportInput): Promise<Result<boolean, ApiError>>;
}
