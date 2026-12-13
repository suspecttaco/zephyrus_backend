import { test } from "node:test";
import assert from "node:assert/strict";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseSearchQuery } from "../src/presentation/request-validation.js";
import { dashboardQuerySchema } from "../src/presentation/schemas/dashboard-schemas.js";
import { withDashboardWorld } from "./support/dashboard-world.js";

function parse(query: Record<string, unknown>) {
    return parseSearchQuery(dashboardQuerySchema, query);
}

function failure(query: Record<string, unknown>): RequestValidationError["details"] {
    try {
        parse(query);
    } catch (error) {
        assert.ok(error instanceof RequestValidationError, "RequestValidationError expected");
        return error.details;
    }
    return assert.fail(`${JSON.stringify(query)} must fail`);
}

void test("R2: defaults are recentLimit 10 and upcomingDays 30", () => {
    assert.deepEqual(parse({}), { recentLimit: 10, upcomingDays: 30 });
});

void test("R2: the bounds are inclusive: recentLimit 1..50 and upcomingDays 1..90", () => {
    assert.equal(parse({ recentLimit: "1" }).recentLimit, 1);
    assert.equal(parse({ recentLimit: "50" }).recentLimit, 50);
    assert.equal(parse({ upcomingDays: "1" }).upcomingDays, 1);
    assert.equal(parse({ upcomingDays: "90" }).upcomingDays, 90);
    assert.equal(failure({ recentLimit: "51" })[0].field, "recentLimit");
    assert.equal(failure({ upcomingDays: "91" })[0].field, "upcomingDays");
});

void test("R2: zero, negative, text, decimals and repeated keys are rejected naming the field", () => {
    for (const value of ["0", "-1", "abc", "1.5", "", " 5 ", "1e1"]) {
        assert.equal(failure({ recentLimit: value })[0].field, "recentLimit", value);
        assert.equal(failure({ upcomingDays: value })[0].field, "upcomingDays", value);
    }
    assert.equal(failure({ recentLimit: ["1", "2"] })[0].field, "recentLimit");
    assert.equal(failure({ upcomingDays: ["1", "2"] })[0].field, "upcomingDays");
});

void test("R2: an unknown parameter is rejected", () => {
    const details = failure({ limit: "5" });
    assert.equal(details.length, 1);
    assert.ok(details[0].message.length > 0);
});

void test("R2: over HTTP the 400 carries details and comes after authentication and authorization", async () => {
    await withDashboardWorld(async (w) => {
        const bad = await w.get(w.ana, "recentLimit=0");
        assert.equal(bad.status, 400);
        const error = bad.body.error as { code: string; details: { field: string; message: string }[] };
        assert.equal(error.details[0].field, "recentLimit");
        assert.equal((await w.get(undefined, "recentLimit=0")).status, 401);
        assert.equal((await w.get(w.reader, "upcomingDays=91")).status, 400);
        assert.equal((await w.get(w.ana, "recentLimit=1&upcomingDays=1")).status, 200);
    });
});
