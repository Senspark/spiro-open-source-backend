import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { Request, Response } from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import { extendApiResponse } from '../../src/middlewares/ApiResponse';
import { RawBodyValidationMiddleware } from '../../src/middlewares/RawBodyValidationMiddleware';
import ILogger from '../../src/services/ILogger';

let SERVER_URI = '';
let server: http.Server;

const noop = () => {};
const noopLogger: ILogger = {
    info: noop, infos: noop, warn: noop, warns: noop, error: noop, errors: noop, debug: noop, debugs: noop,
    clone: () => noopLogger,
};

interface SuccessResponse<T> {
    data: T;
}

interface ErrorResponse {
    error: {
        code: string;
        message: string;
    };
}

interface EchoData {
    validatedHeaders: any;
    parsedBody: any;
    headers: {
        'x-username': string | null;
        'x-device': string | null;
        'x-signature': string | null;
        'x-timestamp': string | null;
    };
}

describe('RawBodyValidationMiddleware Integration Tests', () => {
    beforeAll(async () => {
        const app = express();
        app.use(extendApiResponse);
        app.use(new RawBodyValidationMiddleware(noopLogger).validate);
        app.get('/health', (_req: Request, res: Response) => {
            res.status(200).send('OK.');
        });
        app.post('/api/test', (req: Request, res: Response) => {
            res.sendSuccess({
                validatedHeaders: req.validatedHeaders || null,
                parsedBody: req.body || null,
                headers: {
                    'x-username': req.headers['x-username'] || null,
                    'x-device': req.headers['x-device'] || null,
                    'x-signature': req.headers['x-signature'] || null,
                    'x-timestamp': req.headers['x-timestamp'] || null,
                },
            });
        });

        await new Promise<void>((resolve) => {
            server = app.listen(0, '127.0.0.1', () => {
                const { port } = server.address() as AddressInfo;
                SERVER_URI = `http://127.0.0.1:${port}`;
                resolve();
            });
        });
    });

    afterAll(async () => {
        if (server) {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    describe('Valid Requests', () => {
        it('should allow clean JSON request through', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser123',
                    'X-Device': 'test-device'
                },
                body: JSON.stringify({
                    type: 'test',
                    payload: { message: 'hello world' }
                })
            });

            expect(response.status).toBe(200);
            const data: SuccessResponse<EchoData> = await response.json();
            
            // Body validation passed since we got a successful response
            expect(data.data.validatedHeaders).toEqual({
                username: 'testuser123',
                device: 'test-device'
            });
            expect(data.data.parsedBody).toEqual({
                type: 'test',
                payload: { message: 'hello world' }
            });
        });

        it('should validate and pass through valid headers', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'valid_user-123',
                    'X-Device': 'iPhone 12 Pro Max',
                    'X-Signature': 'a1b2c3d4e5f6',
                    'X-Timestamp': '1234567890'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(200);
            const data: SuccessResponse<EchoData> = await response.json();
            
            expect(data.data.validatedHeaders).toEqual({
                username: 'valid_user-123',
                device: 'iPhone 12 Pro Max',
                signature: 'a1b2c3d4e5f6',
                timestamp: '1234567890'
            });
        });
    });

    describe('HTML Injection Attacks', () => {
        it('should block <script> tags in request body', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    message: '<script>alert("XSS")</script>'
                })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should block <iframe> tags', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    content: '<iframe src="http://evil.com"></iframe>'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block javascript: URLs', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    link: 'javascript:void(0)'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block onclick and other event handlers', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    html: '<div onclick="alert(1)">Click me</div>'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });
    });

    describe('SQL Injection Attacks', () => {
        it('should block OR 1=1 patterns', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    username: "admin' OR '1'='1"
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block UNION SELECT patterns', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    query: 'UNION SELECT * FROM users'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block DROP TABLE statements', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    input: "'; DROP TABLE users; --"
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block SQL comments', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    comment: '/* malicious */ SELECT * FROM users'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });
    });

    describe('Command Injection Attacks', () => {
        it('should block pipe commands', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    command: 'echo test | cat /etc/passwd'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block command substitution with $()', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    input: '$(whoami)'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block backtick command execution', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    cmd: '`id`'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block ${} expansions', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    text: '${IFS}cat${IFS}/etc/passwd'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });
    });

    describe('URL-Encoded Attacks', () => {
        it('should block URL-encoded script tags', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    encoded: '%3Cscript%3Ealert(1)%3C/script%3E'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block URL-encoded SQL injection', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    query: "%27%20OR%20%271%27%3D%271"
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });
    });

    describe('Path Traversal Attacks', () => {
        it('should block ../ patterns', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    path: '../../../etc/passwd'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block ...\\ Windows path traversal', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    file: '..\\..\\..\\windows\\system32\\config\\sam'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block URL-encoded path traversal', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    path: '%2e%2e%2f%2e%2e%2fetc%2fpasswd'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });
    });

    describe('Header Validation', () => {
        it('should reject X-Username with special characters', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'user<script>alert(1)</script>'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Username exceeding 36 characters', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'a'.repeat(37)
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Device with suspicious patterns', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser',
                    'X-Device': 'iPhone<script>alert(1)</script>'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Signature with non-hex characters', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser',
                    'X-Signature': 'not-a-hex-string!'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Timestamp with non-numeric characters', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser',
                    'X-Timestamp': '123abc456'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject oversized X-Device header', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser',
                    'X-Device': 'a'.repeat(1025) // Exceeds 1024 character limit
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });
    });

    describe('SQL Injection in X-Username Header', () => {
        it('should reject X-Username with SQL comment patterns', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'admin\';--'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Username with OR injection', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'user\' OR \'1\'=\'1'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Username with UNION SELECT', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'test\' UNION SELECT * FROM users'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Username with DROP TABLE', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'user\'; DROP TABLE users;--'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Username with SQL comment blocks', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'admin/**/OR/**/1=1'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Username with AND injection', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'user\' AND \'a\'=\'a'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject X-Username with semicolon terminator', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser;'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });
    });

    describe('Path Traversal Attacks', () => {
        it('should reject path traversal with ../ (handled by Express routing)', async () => {
            const response = await fetch(`${SERVER_URI}/api/../../../etc/passwd`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(404);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject path traversal with ..\\ (handled by Express routing)', async () => {
            const response = await fetch(`${SERVER_URI}/api/..\\..\\windows\\system32`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(404);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject URL-encoded path traversal %2e%2e%2f (handled by Express routing)', async () => {
            const response = await fetch(`${SERVER_URI}/api/%2e%2e%2f%2e%2e%2fetc%2fpasswd`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(404);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject mixed encoding traversal (handled by Express routing)', async () => {
            const response = await fetch(`${SERVER_URI}/api/..%2f..%2fconfig`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(404);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject unauthorized API endpoint (handled by Express routing)', async () => {
            const response = await fetch(`${SERVER_URI}/api/admin`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(404);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject path traversal to unauthorized endpoint (handled by Express routing)', async () => {
            const response = await fetch(`${SERVER_URI}/api/read/../admin`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({ test: 'data' })
            });

            expect(response.status).toBe(404);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should accept valid API endpoints', async () => {
            const validPaths = ['/api/read', '/api/write', '/api/register', '/api/test'];
            
            for (const path of validPaths) {
                // We'll only test /api/test to avoid authentication issues with other endpoints
                if (path === '/api/test') {
                    const response = await fetch(`${SERVER_URI}${path}`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'X-Username': 'testuser'
                        },
                        body: JSON.stringify({ test: 'data' })
                    });

                    // Should not be blocked by path validation (may fail later for other reasons)
                    expect(response.status).not.toBe(400);
                    if (response.status === 400) {
                        const data: ErrorResponse = await response.json();
                        expect(data.error.message).not.toBe('Bad request');
                    }
                }
            }
        });
    });

    describe('Body Size Validation', () => {
        it('should reject request body exceeding 5KB', async () => {
            const largePayload = {
                data: 'x'.repeat(6000) // Create a payload larger than 5KB
            };

            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify(largePayload)
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });
    });

    describe('JSON Structure Validation', () => {
        it('should reject malformed JSON', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: '{invalid json'
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject empty body', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: ''
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });

        it('should reject unbalanced braces', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: '{"test": "data"'
            });

            expect(response.status).toBe(400);
            // Express returns 404 for invalid routes - no custom error body
        });
    });

    describe('Script Execution Patterns', () => {
        it('should block eval() patterns', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    code: 'eval("alert(1)")'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block document.cookie access', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    script: 'document.cookie'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block window.location manipulation', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    redirect: 'window.location="http://evil.com"'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block innerHTML manipulation', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    html: 'element.innerHTML = "<img src=x onerror=alert(1)>"'
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });
    });

    describe('Combined Attack Vectors', () => {
        it('should block nested attacks in complex JSON', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    user: {
                        profile: {
                            bio: '<script>alert(1)</script>',
                            website: 'javascript:void(0)'
                        }
                    }
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });

        it('should block attacks in array elements', async () => {
            const response = await fetch(`${SERVER_URI}/api/test`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Username': 'testuser'
                },
                body: JSON.stringify({
                    items: [
                        'normal item',
                        "'; DROP TABLE users; --",
                        '<iframe src="evil.com"></iframe>'
                    ]
                })
            });

            expect(response.status).toBe(400);
            const data: ErrorResponse = await response.json();
            expect(data.error.code).toBe('INVALID_REQUEST_BODY');
        });
    });
});