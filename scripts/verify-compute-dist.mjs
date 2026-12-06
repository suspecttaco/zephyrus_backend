import { loadComputeConfig } from "../dist/infrastructure/compute/compute-config.js";
import { WorkerPoolComputePool } from "../dist/infrastructure/compute/worker-pool-compute-pool.js";

const emptyReport = {
    group: { name: "Casa" },
    generatedAtMs: Date.UTC(2026, 10, 25, 19, 45),
    period: { fromMs: Date.UTC(2026, 5, 1, 6), toMs: Date.UTC(2026, 11, 1, 6) },
    memberNames: [],
    balance: { expenseCount: 0, expensesInCents: 0, totalOwedInCents: 0, members: [] },
    distribution: { expenseCount: 0, totalInCents: 0, byCategory: [], byPerson: [] },
    budget: {
        rows: [],
        unbudgeted: [],
        totals: { limitInCents: 0, consumedInCents: 0, deviationInCents: 0, usedPercent: null },
    },
    analytics: {
        series: [],
        summary: {
            expenseCount: 0,
            totalInCents: 0,
            monthsCounted: 0,
            averageMonthlyInCents: null,
            medianMonthlyInCents: null,
            highestMonth: null,
            lowestMonth: null,
            expense: { averageInCents: 0, p50InCents: 0, p90InCents: 0, maxInCents: 0 },
        },
        trend: {
            method: "linear-regression",
            points: 0,
            direction: "insufficient_data",
            slopeInCentsPerMonth: null,
            slopePercentOfMean: null,
        },
        members: [],
        debts: { nodes: [], edges: [], totalTransferInCents: 0, transferCount: 0, settled: true },
    },
};

const pool = new WorkerPoolComputePool(loadComputeConfig({ COMPUTE_MAX_WORKERS: "1" }));
try {
    const echoed = await pool.run("diagnostic.echo", { value: "dist" });
    const { threadId } = await pool.run("diagnostic.thread-id", {});
    const balance = await pool.run("reports.household-balance", {
        expenses: [{ amountInCents: 700 }, { amountInCents: 300 }],
        nets: [
            { userId: "a", netInCents: -200 },
            { userId: "b", netInCents: 200 },
        ],
    });
    const analytics = await pool.run("reports.household-analytics", {
        months: [{ month: "2026-01", fromMs: 0, toMs: 1000, complete: true }],
        memberIds: ["a"],
        expenses: [{ id: "e1", paidBy: "a", amountInCents: 500, dateMs: 10 }],
        shares: [],
    });
    const debts = await pool.run("reports.simplified-debts", {
        nets: [
            { userId: "a", netInCents: -300 },
            { userId: "b", netInCents: 300 },
        ],
    });
    if (echoed.value !== "dist" || threadId === 0)
        throw new Error("compute pool from dist/ returned unexpected results");
    if (
        balance.period.expensesInCents !== 1000 ||
        balance.totalOwedInCents !== 200 ||
        balance.members[0].userId !== "b"
    )
        throw new Error("reports task from dist/ returned unexpected results");
    if (
        analytics.summary.totalInCents !== 500 ||
        analytics.members[0].paidInCents !== 500 ||
        debts.edges.length !== 1 ||
        debts.edges[0].amountInCents !== 300
    )
        throw new Error("analytics tasks from dist/ returned unexpected results");
    const xlsx = await pool.run("reports.export-xlsx", emptyReport);
    const pdf = await pool.run("reports.export-pdf", emptyReport);
    if (xlsx.bytes[0] !== 0x50 || xlsx.bytes[1] !== 0x4b || xlsx.bytes[2] !== 0x03 || xlsx.bytes[3] !== 0x04)
        throw new Error("xlsx export from dist/ did not return a zip (PK) file");
    if (Buffer.from(pdf.bytes.subarray(0, 5)).toString("latin1") !== "%PDF-")
        throw new Error("pdf export from dist/ did not return a %PDF file");
    const csv = await pool.run("reports.export-csv", emptyReport);
    if (csv.bytes[0] !== 0xef || csv.bytes[1] !== 0xbb || csv.bytes[2] !== 0xbf)
        throw new Error("csv export from dist/ did not start with the UTF-8 BOM");
    console.log(`compute dist ok (threadId ${String(threadId)})`);
} finally {
    await pool.close();
}
