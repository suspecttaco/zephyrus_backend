import { test } from "node:test";
import assert from "node:assert/strict";
import { Feedback } from "../src/domain/entities/feedback.js";
import { FeedbackStatus, FeedbackType, UserRole } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { Permission, rolesWith } from "../src/domain/permissions.js";
import { newFeedback } from "./support/feedback-support.js";

void test("R2: un comentario nace NEW, sin contexto y sin cambio de estado", () => {
    const feedback = newFeedback();
    assert.deepEqual(
        [feedback.status, feedback.statusChangedAt, feedback.page, feedback.appVersion, feedback.userAgent],
        [FeedbackStatus.NEW, null, null, null, null],
    );
    assert.deepEqual([feedback.screenWidth, feedback.screenHeight], [null, null]);
    assert.deepEqual(Object.values(FeedbackType), ["BUG", "IDEA", "OTHER"]);
});

void test("R3: la entidad rechaza mensajes fuera de 10 a 2000 caracteres", () => {
    for (const length of [9, 2001]) {
        assert.throws(() => newFeedback({ message: "x".repeat(length) }), DomainValidationError);
    }
    for (const length of [10, 2000]) assert.equal(newFeedback({ message: "x".repeat(length) }).message.length, length);
});

void test("D4: el navegador se recorta a 300 y uno vacío queda en null", () => {
    assert.equal(newFeedback({ userAgent: "a".repeat(400) }).userAgent, "a".repeat(300));
    assert.equal(newFeedback({ userAgent: "   " }).userAgent, null);
    assert.equal(newFeedback({ userAgent: "Mozilla/5.0" }).userAgent, "Mozilla/5.0");
});

void test("R8: el estado cambia en cualquier dirección y repetirlo devuelve la misma instancia", () => {
    const first = new Date("2026-12-29T10:00:00.000Z");
    const second = new Date("2026-12-29T11:00:00.000Z");
    const resolved = newFeedback().withStatus(FeedbackStatus.RESOLVED, first);
    assert.deepEqual([resolved.status, resolved.statusChangedAt], [FeedbackStatus.RESOLVED, first]);
    assert.equal(resolved.withStatus(FeedbackStatus.RESOLVED, second), resolved);
    const reopened = resolved.withStatus(FeedbackStatus.NEW, second);
    assert.deepEqual([reopened.status, reopened.statusChangedAt], [FeedbackStatus.NEW, second]);
    assert.deepEqual(Feedback.restore(reopened.toProps()).toProps(), reopened.toProps());
});

void test("R10: enviar lo pueden todos los roles y gestionar solo el administrador del sistema", () => {
    assert.deepEqual(rolesWith(Permission.FEEDBACK_SEND), Object.values(UserRole));
    assert.deepEqual(rolesWith(Permission.FEEDBACK_MANAGE), [UserRole.SYSTEM_ADMIN]);
});
