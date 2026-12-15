import {Request, Response} from "express";
import {IDatabaseManager, ILogger} from "../services";
import {ErrorCode} from "../middlewares/ApiResponse";
import BugReportService from "../services/impl/BugReportService";
import IBugReportService from "../services/IBugReportService";
import {BugReportInput} from "../types/BugReport";

const TAG = '[BRH]';
const MAX_TEXT_LENGTH = 5000;

/**
 * Handles unauthenticated crash/bug reports from game clients. Accepts and stores whatever
 * it is given rather than rejecting malformed/partial payloads - the client only cares about
 * getting a 200 back (following the standard {data}/{error} envelope via res.sendSuccess/sendServerError; see CONTRIBUTING.md).
 */
export default class BugReportHandler {
    private readonly logger: ILogger;
    private readonly bugReportService: IBugReportService;

    constructor(database: IDatabaseManager, logger: ILogger) {
        this.logger = logger.clone(TAG);
        this.bugReportService = new BugReportService(database, this.logger);
    }

    submit = async (req: Request, res: Response) => {
        try {
            const report = this.parseRequestBody(req.body);

            const insertR = await this.bugReportService.submitBugReport(report);
            if (insertR.isErr()) {
                this.logger.error(`Failed to store bug report: ${insertR.error.message}`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR);
            }

            return res.sendSuccess({success: true});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing bug report: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    private toBoundedString(value: unknown, maxLength: number): string {
        if (typeof value !== 'string') return '';
        return value.length > maxLength ? value.slice(0, maxLength) : value;
    }

    private parseRequestBody(body: any): BugReportInput {
        const payload = body && typeof body === 'object' ? body : {};

        return {
            source: this.toBoundedString(payload.source, 100),
            error: this.toBoundedString(payload.error, MAX_TEXT_LENGTH),
            stackTrace: this.toBoundedString(payload.stackTrace, MAX_TEXT_LENGTH),
            platform: this.toBoundedString(payload.platform, 50),
            guestName: typeof payload.guestName === 'string' && payload.guestName.trim() !== ''
                ? this.toBoundedString(payload.guestName, 100)
                : null,
            deviceModel: this.toBoundedString(payload.deviceModel, 100),
            appVersion: this.toBoundedString(payload.appVersion, 50),
            timeUtc: this.toBoundedString(payload.timeUtc, 50),
        };
    }
}
