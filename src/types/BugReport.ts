export type BugReportInput = {
    source: string;
    error: string;
    stackTrace: string;
    platform: string;
    guestName: string | null;
    deviceModel: string;
    appVersion: string;
    timeUtc: string;
};
