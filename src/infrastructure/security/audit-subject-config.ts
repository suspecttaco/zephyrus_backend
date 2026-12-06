import { ConfigError } from "../persistence-config.js";

export const AUDIT_SUBJECT_KEY_MIN_LENGTH = 16;

export interface AuditSubjectConfig {
    subjectKey: string | undefined;
}

// Un valor vacío equivale a «ausente», como en .env.example; uno corto se rechaza sin repetirlo en el mensaje.
export function loadAuditSubjectConfig(env: NodeJS.ProcessEnv): AuditSubjectConfig {
    const raw = env.AUDIT_SUBJECT_KEY;
    if (raw === undefined || raw.trim() === "") return { subjectKey: undefined };
    if (raw.length < AUDIT_SUBJECT_KEY_MIN_LENGTH) {
        throw new ConfigError(
            "AUDIT_SUBJECT_KEY",
            `must be at least ${String(AUDIT_SUBJECT_KEY_MIN_LENGTH)} characters`,
        );
    }
    return { subjectKey: raw };
}
