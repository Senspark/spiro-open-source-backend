import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";
import {BugReportInput} from "../../../types/BugReport";

export default class BugReportRepo {
    constructor(private readonly logger: ILogger) {
    }

    async insert(report: BugReportInput, executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        // guest_key/error_hash are generated columns backing idx_client_bug_report_dedup - a repeat
        // report from the same guest with the same error bumps the existing row instead of inserting
        // a new one, so identical crashes don't flood the table.
        const sql = `INSERT INTO client_bug_report (source, error_log, platform, guest_name, device_model,
                                                     app_version, time_utc)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)
                     ON CONFLICT (guest_key, error_hash) DO UPDATE
                         SET occurrence_count = client_bug_report.occurrence_count + 1,
                             last_seen_at     = NOW(),
                             platform         = EXCLUDED.platform,
                             device_model     = EXCLUDED.device_model,
                             app_version      = EXCLUDED.app_version,
                             time_utc         = EXCLUDED.time_utc;`;

        const errorLog = report.stackTrace ? `${report.error}\n\n${report.stackTrace}` : report.error;

        const parsedTimeUtc = report.timeUtc ? new Date(report.timeUtc) : null;
        const timeUtcValue = parsedTimeUtc && !Number.isNaN(parsedTimeUtc.getTime())
            ? parsedTimeUtc.toISOString()
            : null;

        const values = [
            report.source || null,
            errorLog,
            report.platform || null,
            report.guestName,
            report.deviceModel || null,
            report.appVersion || null,
            timeUtcValue,
        ];

        const resR = await executor.query(sql, values);
        if (resR.isErr()) {
            this.logger.error(`Failed to insert client bug report: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(true);
    }
}
