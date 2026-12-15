// Regression tests for the 2026-12-05 security review, Critical #1 and #2:
//  #1 'dev-test-jwt' let anyone call /force_login_google as any email, and that route had no signature check.
//  #2 one request (JSON body `null`) threw inside an async handler, became an unhandledRejection and
//     shut the whole server down.
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import express, {NextFunction, Request, Response} from 'express';
import 'express-async-errors';
import {AddressInfo} from 'net';
import http from 'http';
import {ErrorCode, extendApiResponse} from '../middlewares/ApiResponse';
import {RawBodyValidationMiddleware} from '../middlewares/RawBodyValidationMiddleware';
import {GoogleJwtVerificationMiddleware} from '../middlewares/GoogleJwtVerificationMiddleware';
import {AppleJwtVerificationMiddleware} from '../middlewares/AppleJwtVerificationMiddleware';
import {HmacVerificationMiddleware} from '../middlewares/HmacVerificationMiddleware';
import {ILogger, ISessionService, IUserControllerService} from '../services';

const noop = () => {};
const logger: ILogger = {
    info: noop, infos: noop, warn: noop, warns: noop, error: noop, errors: noop, debug: noop, debugs: noop,
    clone: () => logger,
};

function buildApp(allowDevJwt: boolean) {
    const signatureMW = new HmacVerificationMiddleware(
        'a'.repeat(64), {} as IUserControllerService, {} as ISessionService, logger);
    const googleJwtMW = new GoogleJwtVerificationMiddleware(logger, allowDevJwt, 'test-client-id');
    const appleJwtMW = new AppleJwtVerificationMiddleware(logger, allowDevJwt, 'test.bundle');
    const ok = (_req: Request, res: Response) => res.sendSuccess({ok: true});

    const app = express();
    app.use(extendApiResponse);
    app.use(new RawBodyValidationMiddleware(logger).validate);
    app.post('/api/force_login_google', signatureMW.verifyRegisterSignature, googleJwtMW.verifyGoogleToken, ok);
    app.post('/api/google_only', googleJwtMW.verifyGoogleToken, ok);
    app.post('/api/apple_only', appleJwtMW.verifyAppleToken, ok);
    app.post('/api/async_throw', async () => { throw new Error('async boom'); });
    app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
        if (res.headersSent) return next(err);
        res.sendServerError(ErrorCode.INTERNAL_ERROR);
    });
    return app;
}

function listen(app: express.Express): Promise<{ server: http.Server, base: string }> {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => {
            resolve({server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`});
        });
    });
}

const json = (body: string, headers: Record<string, string> = {}) => ({
    method: 'POST', body, headers: {'Content-Type': 'application/json', ...headers},
});

describe('security regression (#1 dev JWT bypass, #2 crash on bad input)', () => {
    let unhandled: unknown[] = [];
    const onUnhandled = (r: unknown) => unhandled.push(r);
    let prod: { server: http.Server, base: string };
    let dev: { server: http.Server, base: string };

    beforeAll(async () => {
        process.on('unhandledRejection', onUnhandled);
        prod = await listen(buildApp(false));
        dev = await listen(buildApp(true));
    });

    afterAll(() => {
        process.off('unhandledRejection', onUnhandled);
        prod.server.close();
        dev.server.close();
    });

    const devBody = JSON.stringify({email: 'victim@example.com', google_id: '123', jwt: 'dev-test-jwt'});

    it('#1 force_login_google without a register signature is rejected', async () => {
        const res = await fetch(`${prod.base}/api/force_login_google`, json(devBody));
        expect(res.status).toBe(403);
    });

    it('#1 dev-test-jwt is rejected when ALLOW_DEV_JWT is off', async () => {
        const res = await fetch(`${prod.base}/api/google_only`, json(devBody));
        expect(res.status).toBe(403);
    });

    it('#1 dev-test-apple-jwt is rejected when ALLOW_DEV_JWT is off', async () => {
        const body = JSON.stringify({apple_id: '001', identity_token: 'dev-test-apple-jwt'});
        const res = await fetch(`${prod.base}/api/apple_only`, json(body));
        expect(res.status).toBe(403);
    });

    it('#1 dev-test-jwt still works locally when ALLOW_DEV_JWT is on', async () => {
        const res = await fetch(`${dev.base}/api/google_only`, json(devBody));
        expect(res.status).toBe(200);
    });

    it('#2 JSON body `null` is a 400, not a crash', async () => {
        const res = await fetch(`${prod.base}/api/google_only`, json('null'));
        expect(res.status).toBe(400);
    });

    it('#2 an async handler that throws returns 500 and leaves no unhandled rejection', async () => {
        const r1 = await fetch(`${prod.base}/api/async_throw`, json('{}'));
        expect(r1.status).toBe(500);
        // Server still answers afterwards.
        const r2 = await fetch(`${prod.base}/api/google_only`, json('null'));
        expect(r2.status).toBe(400);
        expect(unhandled).toEqual([]);
    });
});
