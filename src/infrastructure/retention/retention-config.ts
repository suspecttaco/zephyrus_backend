import { readBoolean } from "../persistence-config.js";

export function loadRetentionConfig(env: NodeJS.ProcessEnv): { enabled: boolean } {
    return { enabled: readBoolean(env, "DATA_RETENTION_ENABLED", true) };
}
