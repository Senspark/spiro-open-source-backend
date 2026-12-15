import {NextFunction, Request, Response} from 'express';
import getRawBody from 'raw-body';
import {ErrorCode} from './ApiResponse';
import ILogger from '../services/ILogger';

// Extend Express Request interface to include validated data
declare global {
    namespace Express {
        interface Request {
            validatedHeaders?: ValidatedHeaders;
            bodyStr?: string; // Store raw body string for logging if needed
        }
    }
}

// Validated headers structure
interface ValidatedHeaders {
    username?: string;
    device?: string;
    ipAddress?: string;
    signature?: string;
    timestamp?: string;
    secret?: string;
    locate?: string; // New field for x-locate header value
}

// Configuration constants
const MAX_BODY_SIZE = 1024 * 1024; // 1Mb limit
const MAX_HEADER_LENGTH = 1024; // 1KB per header
const MAX_USERNAME_LENGTH = 50; // Max username length
const MAX_SIGNATURE_LENGTH = 128; // Max HMAC signature length
const SECRET_LENGTH = 64;

// Header names
const X_USERNAME_HEADER = 'x-username';
const X_DEVICE_HEADER = 'x-device';
const X_SIGNATURE_HEADER = 'x-signature';
const X_TIMESTAMP_HEADER = 'x-timestamp';
const X_SECRET_HEADER = 'x-secret';
const X_LOCATE_HEADER = 'x-locate'; // New header for RequestUtils location info

// Bug reports carry freeform stack traces/error text that legitimately contains things the
// SUSPICIOUS_PATTERNS heuristic below flags (backticks, ${...}, ../ path segments, DB error
// text like "DROP TABLE", etc.) - the pattern check is skipped for this path so real crash
// reports aren't silently dropped. JSON parsing and the body size limit still apply.
const BUG_REPORT_PATH = '/api/bug-report';

/**
 * Raw body validation middleware that inspects request content BEFORE body-parser
 * Detects suspicious patterns and malicious input at the text level
 */
export class RawBodyValidationMiddleware {
    // PERFORMANCE OPTIMIZED: Removed redundant validation layers based on empirical testing
    // - SQL injection checks: redundant (character restrictions are sufficient)  
    // - Path traversal checks: redundant (Express routing handles these)
    // - Suspicious patterns: retained (may contain non-redundant HTML/script patterns)
    private readonly TEST_ENABLE_SUSPICIOUS_PATTERNS = true;
    private readonly SUSPICIOUS_PATTERNS = [
        // HTML injection patterns
        /<script[\s\S]*?>/i,
        /<\/script>/i,
        /<iframe[\s\S]*?>/i,
        /<object[\s\S]*?>/i,
        /<embed[\s\S]*?>/i,
        /javascript:/i,
        /vbscript:/i,
        /on\w+\s*=/i, // onload=, onclick=, etc.

        // SQL injection patterns
        /('\s*(or|and)\s*')|('\s*(or|and)\s*\d+\s*=\s*\d+)/i,
        /union\s+select/i,
        /insert\s+into/i,
        /delete\s+from/i,
        /drop\s+(table|database)/i,
        /;\s*--.*/,
        /\/\*[\s\S]*?\*\//,

        // Command injection patterns
        /[|&;]\s*(cat|ls|pwd|whoami|id|uname)/i,
        /\$\([^)]+\)/,
        /`[^`]+`/,
        /\${[^}]+}/,

        // URL-encoded versions of dangerous characters
        /%3[cC]script/i, // %3C = <
        /%3[eE]/i,       // %3E = >
        /%2[27]/i,       // %22 = ", %27 = '
        /%3[bB]/i,       // %3B = ;

        // Path traversal
        /\.\.[\/\\]/,
        /%2[eE]%2[eE]%2[fF]/i, // ../
        /%2[eE]%2[eE]%5[cC]/i, // ..\

        // Script execution patterns
        /eval\s*\(/i,
        /document\s*\./i,
        /window\s*\./i,
        /\.innerHTML/i,
        /\.outerHTML/i,
    ];

    private readonly logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone('[SECURITY]');
    }

    /**
     * Main validation middleware function
     */
    validate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            // Skip validation for GET requests and health checks
            if (req.method === 'GET' || req.path === '/' || req.path === '/health') {
                return next();
            }

            // Validate headers first
            const headerValidation = this.validateHeaders(req);
            if (!headerValidation.isValid) {
                this.logger.error(`Header validation failed: ${headerValidation.error} (IP: ${req.ip})`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, 'Bad request');
            }

            // Store validated headers
            req.validatedHeaders = headerValidation.validatedHeaders;

            // For POST requests, validate raw body and parse JSON
            if (req.method === 'POST') {
                const bodyValidation = await this.validateRawBody(req);
                if (!bodyValidation.isValid) {
                    this.logger.error(`Body validation failed: ${bodyValidation.error} (IP: ${req.ip})`);
                    return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, 'Bad request');
                }

                req.body = bodyValidation.parsedBody;
                req.bodyStr = bodyValidation.bodyStr;
            }

            next();
        } catch (error) {
            // Log security validation errors
            this.logger.error(`Raw body validation error: ${error}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR, 'Security validation failed');
        }
    };

    /**
     * Validate request headers for suspicious content
     */
    private validateHeaders(req: Request): {
        isValid: boolean;
        error?: string;
        validatedHeaders?: ValidatedHeaders;
    } {
        const validatedHeaders: ValidatedHeaders = {};

        // Check X-Username header
        const username = req.headers[X_USERNAME_HEADER] as string;
        if (username !== undefined) {
            if (username.length > MAX_USERNAME_LENGTH) {
                return {isValid: false, error: 'X-Username header too long'};
            }
            // Check for HTML injection and script patterns that may bypass character restriction
            if (this.TEST_ENABLE_SUSPICIOUS_PATTERNS && this.containsSuspiciousPatterns(username)) {
                return {isValid: false, error: 'X-Username contains suspicious patterns'};
            }
            // Primary security: Character restriction prevents all SQL injection vectors
            // Blocks: quotes, semicolons, spaces, operators, special characters
            if (!/^[a-zA-Z0-9_-]*$/.test(username)) {
                return {isValid: false, error: 'X-Username contains invalid characters'};
            }
            validatedHeaders.username = username.trim();
        }

        // Check X-Device header
        const device = req.headers[X_DEVICE_HEADER] as string;
        if (device !== undefined) {
            if (device.length > MAX_HEADER_LENGTH) {
                return {isValid: false, error: 'X-Device header too long'};
            }
            if (this.containsSuspiciousPatterns(device)) {
                return {isValid: false, error: 'X-Device contains suspicious patterns'};
            }
            validatedHeaders.device = device.trim();
        }

        // Check X-Signature header (should be hex only)
        const signature = req.headers[X_SIGNATURE_HEADER] as string;
        if (signature !== undefined) {
            if (signature.length > MAX_SIGNATURE_LENGTH) {
                return {isValid: false, error: 'X-Signature header too long'};
            }
            if (!/^[a-fA-F0-9]*$/.test(signature)) {
                return {isValid: false, error: 'X-Signature contains non-hex characters'};
            }
            validatedHeaders.signature = signature.trim();
        }

        // Check X-Timestamp header (should be numeric only)
        const timestamp = req.headers[X_TIMESTAMP_HEADER] as string;
        if (timestamp !== undefined) {
            if (!/^\d+$/.test(timestamp)) {
                return {isValid: false, error: 'X-Timestamp contains non-numeric characters'};
            }
            validatedHeaders.timestamp = timestamp.trim();
        }

        validatedHeaders.ipAddress = req.ip || req.socket.remoteAddress;

        // Check client secret header
        const secret = req.headers[X_SECRET_HEADER] as string;
        if (secret !== undefined) {
            if (secret.length !== SECRET_LENGTH) {
                return {isValid: false, error: 'X-Secret length is different 64'};
            }
            validatedHeaders.secret = secret.trim();
        }

        // Check X-Locate header (optional, no strict validation)
        const locate = req.headers[X_LOCATE_HEADER] as string;
        if (locate !== undefined) {
            if (this.containsSuspiciousPatterns(locate)) {
                return {isValid: false, error: 'X-Locate contains suspicious patterns'};
            }
            validatedHeaders.locate = locate.trim();
        }

        return {isValid: true, validatedHeaders};
    }

    /**
     * Validate raw request body before JSON parsing
     */
    private async validateRawBody(req: Request): Promise<{
        isValid: boolean;
        error?: string;
        bodyStr?: string;
        parsedBody?: any;
    }> {
        try {
            // Get raw body as string, with size limit
            const rawBody = await getRawBody(req, {
                limit: MAX_BODY_SIZE,
                encoding: 'utf8'
            }) as string;

            // Parse JSON directly - let JSON.parse handle validation
            let parsedBody: any;
            try {
                parsedBody = JSON.parse(rawBody);
            } catch (jsonError) {
                return {isValid: false, error: 'Invalid JSON format'};
            }

            // Every endpoint destructures req.body, so a top-level null/number/string/boolean body
            // would throw in the handler. Only JSON objects (and arrays) are accepted.
            if (parsedBody === null || typeof parsedBody !== 'object') {
                return {isValid: false, error: 'JSON body must be an object'};
            }

            // Check for suspicious patterns in raw text
            const skipSuspiciousPatternCheck = req.path === BUG_REPORT_PATH;
            if (!skipSuspiciousPatternCheck && this.containsSuspiciousPatterns(rawBody)) {
                return {isValid: false, error: 'Body contains suspicious patterns'};
            }

            return {isValid: true, bodyStr: rawBody, parsedBody};
        } catch (error: any) {
            if (error.type === 'entity.too.large') {
                return {isValid: false, error: 'Request body too large'};
            }
            return {isValid: false, error: 'Failed to read request body'};
        }
    }

    /**
     * Check if text contains any suspicious patterns
     */
    private containsSuspiciousPatterns(text: string): boolean {
        if (!text) return false;

        return this.SUSPICIOUS_PATTERNS.some((pattern: RegExp) => pattern.test(text));
    }


}