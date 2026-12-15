export default interface ILogger {
    info(message: any): void;

    infos(...message: any[]): void;

    warn(message: any): void;

    warns(...message: any[]): void;

    error(err: any): void;

    errors(...err: any[]): void;

    debug(message: any): void;

    debugs(...message: any[]): void;

    clone(prefix: string): ILogger;
}