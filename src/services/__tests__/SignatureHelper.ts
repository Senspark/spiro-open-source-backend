import crypto from "crypto";

export interface ApiHeaders {
    'x-device': string;
    'x-signature': string;
    'x-timestamp': string;
    'x-username'?: string;
}

const device = 'editor'; // Temporary device ID for local testing
const clientId = "evoker";
const client_secret = 'test-secret'

export class SignatureHelper {
    public getHeaders(includeAuth: boolean = true, body: string): ApiHeaders {
        const now = Date.now().toString();
        const headers: ApiHeaders = {
            'x-device': device,
            'x-timestamp': now,
            'x-signature': this.generateSignature(client_secret, now, body)
        };

        if (includeAuth && clientId) {
            headers['x-username'] = clientId;
        }

        return headers;
    }

    createHmacSha256(data: string, secret: string): string {
        const hmac = crypto.createHmac('sha256', secret);
        hmac.update(data);
        return hmac.digest('hex');
    }

    private generateSignature(secret: string, timestamp: string, body: string): string {
        const deviceId = device;
        const username = clientId;
        const timestampValue = timestamp;
        const bodyValue = body || '0';

        const signatureData = deviceId + username + timestampValue + bodyValue;

        return this.createHmacSha256(signatureData, secret);
    }
}