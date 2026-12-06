import { UserRole } from "../src/domain/enums.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { defineRaceScenarios, v1Routes } from "./support/race-scenarios.js";
import type { RaceBackend, Reply } from "./support/race-scenarios.js";
import { startRbacApp } from "./support/rbac-support.js";

async function readReply(response: Response): Promise<Reply> {
    const text = await response.text();
    const isJson = (response.headers.get("content-type") ?? "").includes("json");
    return { status: response.status, body: text && isJson ? (JSON.parse(text) as Reply["body"]) : {} };
}

async function startMemoryBackend(): Promise<RaceBackend> {
    const app = await startRbacApp();
    await seedFixtures(app.repos);
    return {
        harness: {
            repos: app.repos,
            routes: v1Routes,
            retries: () => 0,
            send: async (method, path, options) => readReply(await app.send(method, path, options)),
            addUser: async (role = UserRole.MEMBER) => {
                const user = await app.addUser(role);
                return { id: user.id, token: await app.tokenOf(user) };
            },
        },
        close: () => app.close(),
    };
}

defineRaceScenarios("memoria", startMemoryBackend);
