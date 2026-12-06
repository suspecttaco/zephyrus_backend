import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createStatementRecorder, openPerfDataSource, resolvePerfDatabase } from "./database.js";
import { runCatalog } from "./explain-engine.js";
import { collectMeta, renderMarkdown, renderText } from "./report-format.js";
import { isPerfProfile, loadFixtures, PROFILES } from "./synthetic-data.js";

function option(argv: readonly string[], name: string): string | undefined {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
}

async function main(): Promise<void> {
    resolvePerfDatabase(process.env);
    const argv = process.argv.slice(2);
    const profile = option(argv, "--profile") ?? "standard";
    if (!isPerfProfile(profile)) throw new Error(`unknown profile; use one of: ${Object.keys(PROFILES).join(", ")}`);
    const label = option(argv, "--label") ?? "report";
    if (!/^[a-z0-9-]+$/.test(label)) throw new Error("--label must match ^[a-z0-9-]+$");
    const out = option(argv, "--out") ?? path.join("perf", "reports", `${label}.txt`);

    const recorder = createStatementRecorder();
    const dataSource = await openPerfDataSource({ recorder });
    try {
        const fixtures = await loadFixtures(dataSource, profile);
        const meta = await collectMeta(dataSource, label, profile);
        const reports = await runCatalog({ dataSource, recorder }, fixtures);
        await mkdir(path.dirname(out), { recursive: true });
        await writeFile(out, renderText(meta, reports));
        await writeFile(out.replace(/\.txt$/, "") + ".md", renderMarkdown(meta, reports));
        console.log(`wrote ${String(reports.length)} plans to ${out}`);
    } finally {
        await dataSource.destroy();
    }
}

main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
});
