export interface PlanNodeSummary {
    type: string;
    relation?: string;
    index?: string;
    rowsPlanned: number;
    rowsActual: number;
    sortMethod?: string;
    inputRows?: number;
}

export interface PlanSummary {
    nodes: PlanNodeSummary[];
    executionMs: number;
    planningMs: number;
    sharedHit: number;
    sharedRead: number;
    hasSeqScanOn(tables: readonly string[]): boolean;
    usesIndex(name: string): boolean;
    usesAnyIndex(names: readonly string[]): boolean;
    sortInputRows(): number;
    limitInputRows(): number | undefined;
}

interface RawNode {
    "Node Type": string;
    "Relation Name"?: string;
    "Index Name"?: string;
    "Plan Rows"?: number;
    "Actual Rows"?: number;
    "Actual Loops"?: number;
    "Sort Method"?: string;
    "Shared Hit Blocks"?: number;
    "Shared Read Blocks"?: number;
    Plans?: RawNode[];
}

interface RawExplain {
    Plan: RawNode;
    "Planning Time"?: number;
    "Execution Time"?: number;
}

const SORT_NODES = new Set(["Sort", "Incremental Sort"]);

function actualRows(node: RawNode): number {
    return (node["Actual Rows"] ?? 0) * (node["Actual Loops"] ?? 1);
}

function visit(node: RawNode, into: PlanNodeSummary[]): void {
    const summary: PlanNodeSummary = {
        type: node["Node Type"],
        rowsPlanned: node["Plan Rows"] ?? 0,
        rowsActual: actualRows(node),
    };
    if (node["Relation Name"] !== undefined) summary.relation = node["Relation Name"];
    if (node["Index Name"] !== undefined) summary.index = node["Index Name"];
    if (node["Sort Method"] !== undefined) summary.sortMethod = node["Sort Method"];
    const child = node.Plans?.[0];
    if (child && (SORT_NODES.has(summary.type) || summary.type === "Limit")) summary.inputRows = actualRows(child);
    into.push(summary);
    for (const sub of node.Plans ?? []) visit(sub, into);
}

export function summarizePlan(json: unknown): PlanSummary {
    const root = (Array.isArray(json) ? json[0] : json) as RawExplain;
    const nodes: PlanNodeSummary[] = [];
    visit(root.Plan, nodes);
    return {
        nodes,
        executionMs: root["Execution Time"] ?? 0,
        planningMs: root["Planning Time"] ?? 0,
        sharedHit: root.Plan["Shared Hit Blocks"] ?? 0,
        sharedRead: root.Plan["Shared Read Blocks"] ?? 0,
        hasSeqScanOn: (tables) =>
            nodes.some((node) => node.type.includes("Seq Scan") && tables.includes(node.relation ?? "")),
        usesIndex: (name) => nodes.some((node) => node.index === name),
        usesAnyIndex: (names) => nodes.some((node) => node.index !== undefined && names.includes(node.index)),
        sortInputRows: () =>
            Math.max(0, ...nodes.filter((node) => SORT_NODES.has(node.type)).map((n) => n.inputRows ?? 0)),
        limitInputRows: () => nodes.find((node) => node.type === "Limit")?.inputRows,
    };
}

export function formatNodes(summary: PlanSummary): string[] {
    return summary.nodes.map((node) => {
        const target = [node.relation, node.index ? `idx ${node.index}` : undefined].filter(Boolean).join(" ");
        const sort = node.sortMethod ? ` [${node.sortMethod}]` : "";
        return `${node.type}${target ? ` ${target}` : ""}${sort} rows ${String(node.rowsActual)}/${String(node.rowsPlanned)}`;
    });
}

export function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0;
}
