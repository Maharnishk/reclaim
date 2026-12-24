
import { describe, it, expect } from "vitest";
import { createEvent } from "../src/core/event/event.js";
import { EventStore } from "../src/core/event/event-store.js";

describe("Event Engine", () => {
    it("records events successfully", () => {
        const store = new EventStore();

        store.append(
            createEvent("s1", "a1", "attempt.started", "Started")
        );

        expect(store.count()).toBe(1);
    });

    it("filters events by session", () => {
        const store = new EventStore();

        store.append(
            createEvent("s1", "a1", "attempt.started", "Started")
        );

        store.append(
            createEvent("s2", "a2", "attempt.started", "Started")
        );

        expect(store.getBySession("s1")).toHaveLength(1);
    });

    it("filters events by attempt", () => {
        const store = new EventStore();

        store.append(
            createEvent("s1", "a1", "attempt.started", "Started")
        );

        store.append(
            createEvent("s1", "a2", "attempt.started", "Started")
        );

        expect(store.getByAttempt("a2")).toHaveLength(1);
    });

    it("protects stored events from external modification", () => {
        const store = new EventStore();

        const event = createEvent(
            "s1", "a1", "attempt.started", "Original"
        );

        store.append(event);

        event.message = "Modified";

        const retrieved = store.getAll()[0]!;
        retrieved.message = "Modified again";

        expect(store.getAll()[0]?.message).toBe("Original");
    });
});
