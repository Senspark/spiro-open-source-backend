import {Request} from 'express';

export interface RequestContext {
    ip: string | undefined;
    country: string | undefined;
    language: string | undefined;
    locale: string | undefined;
    rawUserAgent: string | undefined;
    // Include validated header fields for easier access in handlers
    username?: string | undefined;
    device?: string | undefined;
    locate?: string | undefined;
}

function getHeader(req: Request, name: string): string | undefined {
    const val = req.headers[name];
    if (!val) return undefined;
    const raw = Array.isArray(val) ? val[0] : val;
    return raw.trim() || undefined;
}

function sanitizeIp(raw: string | undefined): string | undefined {
    if (!raw) return undefined;
    return raw.match(/^[0-9a-fA-F.:]+/)?.[0] || undefined;
}

function sanitizeCountry(raw: string | undefined): string | undefined {
    if (!raw) return undefined;
    return /^[A-Z]{2}$/.test(raw) ? raw : undefined;
}

function parseLanguage(raw: string | undefined): { language: string | undefined, locale: string | undefined } {
    if (!raw) return {language: undefined, locale: undefined};
    const primaryLocale = raw.split(',')[0]?.split(';')[0]?.trim();
    if (!primaryLocale) return {language: undefined, locale: undefined};
    return {
        language: primaryLocale.split('-')[0]?.toLowerCase() || undefined,
        locale: primaryLocale || undefined,
    };
}

export function extractRequestContext(req: Request): RequestContext {
    const ip = sanitizeIp(
        getHeader(req, 'cf-connecting-ip') ||
        req.ip ||
        req.socket?.remoteAddress
    );

    const rawCountry = getHeader(req, 'cf-ipcountry');
    const country = sanitizeCountry(
        rawCountry === 'XX' || rawCountry === 'T1' ? undefined : rawCountry
    );

    const {language, locale} = parseLanguage(getHeader(req, 'accept-language'));

    // Add values from validatedHeaders if present
    const validatedHeaders = req.validatedHeaders;
    const username = validatedHeaders?.username;
    const device = validatedHeaders?.device;
    const locate = validatedHeaders?.locate;

    return {
        ip,
        country,
        language,
        locale,
        rawUserAgent: getHeader(req, 'user-agent'),
        username,
        device,
        locate,
    };
}
