import { createHmac, randomBytes } from "node:crypto";

const DOMAIN = "sgfpc.audit.subject.v1";
const FINGERPRINT_LENGTH = 16;

type KeyMaterial = string | Uint8Array;

export class SubjectFingerprint {
    constructor(private readonly key: KeyMaterial) {}

    // Separación de dominio: la misma clave de origen (p. ej. el secreto de firma) no sirve para falsificar otra cosa.
    static derive(options: { explicit?: KeyMaterial; fallbackSecret?: KeyMaterial }): SubjectFingerprint {
        const source = options.explicit ?? options.fallbackSecret;
        if (source === undefined) return new SubjectFingerprint(randomBytes(32));
        return new SubjectFingerprint(createHmac("sha256", source).update(DOMAIN).digest());
    }

    of(email: string): string {
        const normalized = email.trim().toLowerCase();
        return createHmac("sha256", this.key).update(normalized).digest("hex").slice(0, FINGERPRINT_LENGTH);
    }
}
