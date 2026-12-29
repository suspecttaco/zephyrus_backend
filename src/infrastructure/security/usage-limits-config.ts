import { DEFAULT_INVITATION_RATE_LIMIT_CONFIG } from "../../application/invitation-throttle.js";
import type { InvitationRateLimitConfig } from "../../application/invitation-throttle.js";
import { DEFAULT_REGISTER_RATE_LIMIT_CONFIG } from "../../application/register-throttle.js";
import type { RegisterRateLimitConfig } from "../../application/register-throttle.js";
import { readInteger } from "../persistence-config.js";

export const DEFAULT_WRITE_QUOTA_PER_DAY = 500;

export interface UsageLimitsConfig {
    // 0 desactiva el cupo.
    writeQuotaPerDay: number;
    register: RegisterRateLimitConfig;
    invitation: InvitationRateLimitConfig;
}

export function loadUsageLimitsConfig(env: NodeJS.ProcessEnv): UsageLimitsConfig {
    const { maxPerIpHour, maxPerIpDay } = DEFAULT_REGISTER_RATE_LIMIT_CONFIG;
    const { maxPerUser, maxPerIp } = DEFAULT_INVITATION_RATE_LIMIT_CONFIG;
    return {
        writeQuotaPerDay: readInteger(env, "USER_WRITE_QUOTA_PER_DAY", DEFAULT_WRITE_QUOTA_PER_DAY, 0, 1_000_000),
        register: {
            maxPerIpHour: readInteger(env, "REGISTER_RATE_LIMIT_IP_HOUR", maxPerIpHour, 0, 10_000),
            maxPerIpDay: readInteger(env, "REGISTER_RATE_LIMIT_IP_DAY", maxPerIpDay, 0, 100_000),
        },
        invitation: {
            maxPerUser: readInteger(env, "INVITATION_RATE_LIMIT_USER_HOUR", maxPerUser, 0, 10_000),
            maxPerIp: readInteger(env, "INVITATION_RATE_LIMIT_IP_HOUR", maxPerIp, 0, 10_000),
        },
    };
}
