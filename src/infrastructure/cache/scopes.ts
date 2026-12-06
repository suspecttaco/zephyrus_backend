export const CATALOG_SCOPE = "cat";

const UUID_SHAPE = /^[0-9a-f-]{36}$/i;

export function groupScope(kind: "exp" | "set" | "rep", groupId: string | undefined): string | undefined {
    return groupId !== undefined && UUID_SHAPE.test(groupId) ? `${kind}:${groupId}` : undefined;
}
