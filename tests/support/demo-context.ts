import { DEMO_FIXTURE_USER_ID } from "../../src/application/request-context.js";
import type { RequestContext } from "../../src/application/request-context.js";

export function demoContext(): RequestContext {
    return { ownerUserId: DEMO_FIXTURE_USER_ID };
}
