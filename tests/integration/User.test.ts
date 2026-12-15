import { describe, it, expect } from 'vitest';
import crypto from 'crypto';

const SERVER_URI = 'http://localhost:8333';
const REGISTER_SECRET = process.env.REGISTER_SECRET ?? '0'.repeat(64);

// New API response types
interface ErrorResponse {
    error: {
        code: string;
        message: string;
    };
}

// Helper function to generate HMAC signature
function generateSignature(deviceInfo: string): string {
    return crypto
        .createHmac('sha256', REGISTER_SECRET)
        .update(deviceInfo)
        .digest('hex');
}

// Avoid creating real user_data rows during tests; /api/register is only
// exercised on requests it rejects before touching the database.
describe('User Integration Tests', () => {
    describe('Registration - New /api/register endpoint', () => {
        it('should reject registration with invalid HMAC signature', async () => {
            const deviceInfo = 'test-device-invalid';
            const invalidSignature = 'invalid-signature';
            
            const response = await fetch(`${SERVER_URI}/api/register`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Device': deviceInfo,
                    'X-Signature': invalidSignature
                },
                body: JSON.stringify({})
            });

            expect(response.status).toBe(403);
            
            const data: ErrorResponse = await response.json();
            console.log(data);

            expect(data).toHaveProperty('error');
            expect(data.error.code).toBe('INVALID_SIGNATURE');
            expect(data.error.message).toContain('signature verification failed');
        });

        it('should reject registration with missing X-Device header', async () => {
            const response = await fetch(`${SERVER_URI}/api/register`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Signature': 'some-signature'
                },
                body: JSON.stringify({})
            });

            expect(response.status).toBe(403);
            
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('MISSING_REQUIRED_FIELD');
            expect(data.error.message).toContain('X-Device');
        });

        it('should reject registration with empty X-Device header', async () => {
            const deviceInfo = '';
            const signature = generateSignature(deviceInfo);
            
            const response = await fetch(`${SERVER_URI}/api/register`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Device': deviceInfo,
                    'X-Signature': signature
                },
                body: JSON.stringify({})
            });

            expect(response.status).toBe(403);
            
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('MISSING_REQUIRED_FIELD');
            expect(data.error.message).toContain('must not be empty');
        });

        it('should reject registration with missing X-Signature header', async () => {
            const response = await fetch(`${SERVER_URI}/api/register`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Device': 'test-device'
                },
                body: JSON.stringify({})
            });

            expect(response.status).toBe(403);

            const data: ErrorResponse = await response.json();
            console.log(data);

            expect(data.error.code).toBe('MISSING_REQUIRED_FIELD');
            expect(data.error.message).toContain('X-Signature');
        });
    });

    describe('Error Handling', () => {
        it('should handle malformed JSON in request body', async () => {
            const response = await fetch(`${SERVER_URI}/api/write`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Device': 'test-device'
                },
                body: 'invalid-json'
            });

            expect(response.status).toBeGreaterThanOrEqual(400);
        });

        it('should handle missing request body', async () => {
            const response = await fetch(`${SERVER_URI}/api/write`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Device': 'test-device'
                }
            });

            expect(response.status).toBeGreaterThanOrEqual(400);
        });

        it('should handle unsupported transaction type', async () => {
            const response = await fetch(`${SERVER_URI}/api/write`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Device': 'test-device'
                },
                body: JSON.stringify({
                    type: 'unsupported-type',
                    payload: {}
                })
            });

            expect(response.status).toBe(400);
            
            const data: ErrorResponse = await response.json();
            expect(data).toHaveProperty('error');
            expect(data.error.code).toBe('INVALID_FIELD_VALUE');
            expect(data.error.message).toContain('Invalid transaction type');
        });
    });
});