const MASK = "[REDACTED]";
const MAX_DEPTH = 6;
const MAX_STRING = 500;
// Acota el trabajo de las expresiones regulares antes del truncado final.
const SCAN_LIMIT = 2000;

const SENSITIVE_KEYS = new Set([
    "authorization",
    "cookie",
    "setcookie",
    "password",
    "passwordhash",
    "newpassword",
    "currentpassword",
    "token",
    "accesstoken",
    "refreshtoken",
    "zxrefresh",
    "idtoken",
    "jwt",
    "secret",
    "jwtsecret",
    "apikey",
    "privatekey",
    "credentials",
]);

// Sobre-redacta a propósito (monkey): es preferible ocultar de más que filtrar un secreto con otro nombre.
const SENSITIVE_SUFFIX = /(token|secret|password|passwd|key)$/;

const VALUE_PATTERNS: readonly RegExp[] = [
    /Bearer\s+[A-Za-z0-9._~+/=-]+/g,
    /Basic\s+[A-Za-z0-9+/=]+/g,
    /\bzx_refresh=[^;\s]*/g,
    /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g,
    /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/g,
    /[^\s@"']+@[^\s@"']+\.[^\s@"']+/g,
];

function isSensitiveKey(key: string): boolean {
    const normalized = key.toLowerCase().replace(/[-_]/g, "");
    return SENSITIVE_KEYS.has(normalized) || SENSITIVE_SUFFIX.test(normalized);
}

// Redacta antes de truncar: cortar primero podría dejar un secreto a medias que ya no coincide con ningún patrón.
export function redactText(value: string, maxLength: number = MAX_STRING): string {
    let text = value.length > SCAN_LIMIT ? value.slice(0, SCAN_LIMIT) : value;
    for (const pattern of VALUE_PATTERNS) text = text.replace(pattern, MASK);
    return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

export function serializeError(error: unknown): { name: string; message?: string } {
    if (error instanceof Error) return { name: error.constructor.name, message: error.message };
    return { name: "UnknownError" };
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
    if (value === null || value === undefined) return value;
    switch (typeof value) {
        case "string":
            return redactText(value);
        case "number":
        case "boolean":
            return value;
        case "bigint":
            return value.toString();
        case "function":
        case "symbol":
            return undefined;
    }
    const node = value;
    if (node instanceof Date) return Number.isNaN(node.getTime()) ? null : node.toISOString();
    if (node instanceof Error) return { name: node.constructor.name };
    if (seen.has(node)) return "[Circular]";
    if (depth >= MAX_DEPTH) return "[Truncated]";
    seen.add(node);
    try {
        if (Array.isArray(node)) {
            return node.map((item) => {
                try {
                    return walk(item, depth + 1, seen) ?? null;
                } catch {
                    return "[Unreadable]";
                }
            });
        }
        const copy: Record<string, unknown> = {};
        for (const key of Object.keys(node)) {
            try {
                const item = (node as Record<string, unknown>)[key];
                if (item === undefined) continue;
                const redacted = isSensitiveKey(key) ? MASK : walk(item, depth + 1, seen);
                if (redacted !== undefined) copy[key] = redacted;
            } catch {
                copy[key] = isSensitiveKey(key) ? MASK : "[Unreadable]";
            }
        }
        return copy;
    } catch {
        return "[Unreadable]";
    } finally {
        seen.delete(node);
    }
}

export function redact(value: unknown): unknown {
    return walk(value, 0, new WeakSet());
}
