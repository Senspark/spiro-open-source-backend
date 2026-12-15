import {Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {IDatabaseManager, ILogger} from "../index";
import IBugReportService from "../IBugReportService";
import BugReportRepo from "./repo/BugReportRepo";
import {BugReportInput} from "../../types/BugReport";

const TAG = '[BugReportService]';

export default class BugReportService implements IBugReportService {
    private readonly logger: ILogger;
    private readonly database: IDatabaseManager;
    private readonly bugReportRepo: BugReportRepo;

    constructor(database: IDatabaseManager, logger: ILogger) {
        this.logger = logger.clone(TAG);
        this.database = database;
        this.bugReportRepo = new BugReportRepo(this.logger);
    }

    async submitBugReport(report: BugReportInput): Promise<Result<boolean, ApiError>> {
        return this.bugReportRepo.insert(report, this.database);
    }
}
