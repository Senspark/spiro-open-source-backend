import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as https from 'node:https';
import {ILogger} from '../index';

const TAG = '[IosStoreKitService]';
const SANDBOX_BASE = 'api.storekit-sandbox.itunes.apple.com';
const PRODUCTION_BASE = 'api.storekit.itunes.apple.com';
// Apple: "TransactionIdNotFoundError" — returned when the transaction only exists in the
// other environment (e.g. querying Production for a Sandbox-only transaction).
const TRANSACTION_NOT_FOUND_ERROR_CODE = 4040010;

interface AppleErrorBody {
    errorCode?: number;
    errorMessage?: string;
}

type HostFetchResult =
    | { ok: true; value: AppleSubscriptionResponse }
    | { ok: false; wrongEnvironment: boolean; error: Error };

export type AppleSubscriptionStatus = 1 | 2 | 3 | 4 | 5;

export interface AppleLastTransaction {
    status: AppleSubscriptionStatus;
    originalTransactionId: string;
    signedTransactionInfo: string;
    signedRenewalInfo: string;
}

export interface AppleSubscriptionData {
    subscriptionGroupIdentifier: string;
    lastTransactions: AppleLastTransaction[];
}

export interface AppleSubscriptionResponse {
    data: AppleSubscriptionData[];
    environment: string;
}

function base64url(buf: Buffer): string {
    return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class IosStoreKitService {
    private readonly keyId: string;
    private readonly issuerId: string;
    private readonly privateKey: string;
    private readonly bundleId: string;
    private readonly logger: ILogger;

    constructor(
        keyId: string,
        issuerId: string,
        privateKeyPath: string,
        bundleId: string,
        logger: ILogger
    ) {
        this.keyId = keyId;
        this.issuerId = issuerId;
        this.privateKey = fs.readFileSync(privateKeyPath, 'utf8');
        this.bundleId = bundleId;
        this.logger = logger.clone(TAG);
    }

    async getSubscriptionInfo(originalTransactionId: string): Promise<AppleSubscriptionResponse> {
        // Always try Production first, then fall back to Sandbox on a wrong-environment 404 —
        // this way both real purchases and sandbox/TestFlight purchases verify correctly with
        // no environment configuration needed.
        const primary = await this.fetchFromHost(PRODUCTION_BASE, originalTransactionId);
        if (primary.ok) return primary.value;

        if (!primary.wrongEnvironment) {
            throw primary.error;
        }

        this.logger.info(
            `[Env] transactionId=...${originalTransactionId.slice(-6)} not found on ${PRODUCTION_BASE}, retrying on ${SANDBOX_BASE}`
        );
        const fallback = await this.fetchFromHost(SANDBOX_BASE, originalTransactionId);
        if (fallback.ok) return fallback.value;
        throw fallback.error;
    }

    private async fetchFromHost(host: string, originalTransactionId: string): Promise<HostFetchResult> {
        const jwt = this.generateJwt();
        const path = `/inApps/v1/subscriptions/${originalTransactionId}`;
        const {statusCode, body} = await this.request(host, path, jwt);

        if (statusCode === 200) {
            try {
                return {ok: true, value: JSON.parse(body) as AppleSubscriptionResponse};
            } catch {
                return {ok: false, wrongEnvironment: false, error: new Error(`Failed to parse Apple response: ${body}`)};
            }
        }

        let errorCode: number | undefined;
        try {
            errorCode = (JSON.parse(body) as AppleErrorBody).errorCode;
        } catch {
            // non-JSON error body (e.g. plain-text/HTML error page) — fall through, treat as non-recoverable
        }

        const wrongEnvironment = statusCode === 404 && errorCode === TRANSACTION_NOT_FOUND_ERROR_CODE;
        if (!wrongEnvironment) {
            this.logger.warn(`Apple StoreKit API returned ${statusCode} for transactionId=...${originalTransactionId.slice(-6)} on ${host}: ${body}`);
        }
        return {ok: false, wrongEnvironment, error: new Error(`Apple API error: ${statusCode}`)};
    }

    private request(host: string, path: string, jwt: string): Promise<{ statusCode: number; body: string }> {
        return new Promise((resolve, reject) => {
            const req = https.request(
                {host, path, method: 'GET', headers: {Authorization: `Bearer ${jwt}`}},
                (res) => {
                    let body = '';
                    res.on('data', (chunk: string) => {
                        body += chunk;
                    });
                    res.on('end', () => {
                        resolve({statusCode: res.statusCode ?? 0, body});
                    });
                }
            );
            req.on('error', reject);
            req.end();
        });
    }

    private generateJwt(): string {
        const now = Math.floor(Date.now() / 1000);
        const header = base64url(Buffer.from(JSON.stringify({alg: 'ES256', kid: this.keyId, typ: 'JWT'})));
        const payload = base64url(Buffer.from(JSON.stringify({
            iss: this.issuerId,
            iat: now,
            exp: now + 300,
            aud: 'appstoreconnect-v1',
            bid: this.bundleId,
        })));
        const signingInput = `${header}.${payload}`;
        const sign = crypto.createSign('SHA256');
        sign.update(signingInput);
        const sig = sign.sign({key: this.privateKey, dsaEncoding: 'ieee-p1363'});
        return `${signingInput}.${base64url(sig)}`;
    }
}
