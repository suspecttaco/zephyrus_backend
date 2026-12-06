import { test } from "node:test";
import assert from "node:assert/strict";
import {
    SettlementEventPublisher,
    noopSettlementEvents,
    type SettlementChangedEvent,
} from "../src/application/settlement-events.js";
import { SettlementStatus } from "../src/domain/enums.js";

const event: SettlementChangedEvent = {
    historyEntryId: "h1",
    settlementId: "s1",
    groupId: "g1",
    fromStatus: null,
    toStatus: SettlementStatus.CALCULATED_PENDING,
};

class Recorder {
    readonly seen: SettlementChangedEvent[] = [];
    onSettlementChanged(received: SettlementChangedEvent): void {
        this.seen.push(received);
    }
}

class Throwing {
    onSettlementChanged(): void {
        throw new Error("secret token abc");
    }
}

class Rejecting {
    onSettlementChanged(): Promise<void> {
        return Promise.reject(new Error("secret token abc"));
    }
}

class Hanging {
    onSettlementChanged(): Promise<void> {
        return new Promise<void>(() => undefined);
    }
}

void test("R5: publish entrega el evento a cada observador y devuelve de forma sincrona", () => {
    const publisher = new SettlementEventPublisher();
    const first = new Recorder();
    const second = new Recorder();
    publisher.subscribe(first);
    publisher.subscribe(second);
    publisher.publish(event);
    assert.deepEqual(first.seen, [event]);
    assert.deepEqual(second.seen, [event]);
});

void test("R5: sin observadores publish es un no-op y el publicador sin efecto tambien", () => {
    assert.doesNotThrow(() => {
        new SettlementEventPublisher().publish(event);
        noopSettlementEvents.publish(event);
    });
});

void test("R5: un observador que lanza no afecta a los demas ni al llamador y se registra sin datos", () => {
    const logged: [string, unknown][] = [];
    const publisher = new SettlementEventPublisher((name, error) => logged.push([name, error]));
    const after = new Recorder();
    publisher.subscribe(new Throwing());
    publisher.subscribe(after);
    assert.doesNotThrow(() => {
        publisher.publish(event);
    });
    assert.deepEqual(after.seen, [event]);
    assert.deepEqual(
        logged.map(([name]) => name),
        ["Throwing"],
    );
});

void test("R5: un observador que rechaza se absorbe sin unhandledRejection y se registra", async () => {
    const logged: string[] = [];
    const publisher = new SettlementEventPublisher((name) => logged.push(name));
    const after = new Recorder();
    publisher.subscribe(new Rejecting());
    publisher.subscribe(after);
    publisher.publish(event);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(logged, ["Rejecting"]);
    assert.deepEqual(after.seen, [event]);
});

void test("R5: un observador que cuelga no bloquea a publish ni a los siguientes", () => {
    const publisher = new SettlementEventPublisher();
    const after = new Recorder();
    publisher.subscribe(new Hanging());
    publisher.subscribe(after);
    publisher.publish(event);
    assert.deepEqual(after.seen, [event]);
});

void test("R5: la baja es efectiva y es idempotente", () => {
    const publisher = new SettlementEventPublisher();
    const recorder = new Recorder();
    const unsubscribe = publisher.subscribe(recorder);
    publisher.publish(event);
    unsubscribe();
    unsubscribe();
    publisher.publish(event);
    assert.equal(recorder.seen.length, 1);
});

void test("R5: un log que lanza no rompe publish", () => {
    const publisher = new SettlementEventPublisher(() => {
        throw new Error("log roto");
    });
    publisher.subscribe(new Throwing());
    assert.doesNotThrow(() => {
        publisher.publish(event);
    });
});

void test("R5: darse de baja durante un publish no altera la entrega en curso", () => {
    const publisher = new SettlementEventPublisher();
    const second = new Recorder();
    let unsubscribeSecond = (): void => undefined;
    publisher.subscribe({
        onSettlementChanged: () => {
            unsubscribeSecond();
        },
    });
    unsubscribeSecond = publisher.subscribe(second);
    publisher.publish(event);
    assert.equal(second.seen.length, 1);
});
