import assert from "node:assert/strict";

export type PostAs = (path: string, body: unknown) => Promise<{ status: number; body: unknown } | Response>;

async function read(reply: Awaited<ReturnType<PostAs>>): Promise<{ status: number; body: unknown }> {
    return reply instanceof Response ? { status: reply.status, body: await reply.json() } : reply;
}

export async function joinByInvitation(
    asAdmin: PostAs,
    asPerson: PostAs,
    groupId: string,
    role = "MEMBER",
    prefix = "/api/v1",
): Promise<void> {
    const invitation = await read(await asAdmin(`${prefix}/grupohogares/${groupId}/invitaciones`, { role }));
    assert.equal(invitation.status, 201, JSON.stringify(invitation.body));
    const { code } = invitation.body as { code: string };
    const accepted = await read(await asPerson(`${prefix}/invitaciones/aceptar`, { code }));
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
}
