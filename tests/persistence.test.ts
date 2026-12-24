
import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { openDatabase } from "../src/storage/database.js";

import { createTask } from "../src/core/session/task.js";
import { createSession } from "../src/core/session/session.js";
import { createAttempt } from "../src/core/session/attempt.js";
import { createEvent } from "../src/core/event/event.js";

import { TaskRepository } from "../src/storage/repositories/task-repository.js";
import { SessionRepository } from "../src/storage/repositories/session-repository.js";
import { AttemptRepository } from "../src/storage/repositories/attempt-repository.js";
import { EventRepository } from "../src/storage/repositories/event-repository.js";

function createFixture(db: DatabaseSync) {
    const tasks = new TaskRepository(db);
    const sessions = new SessionRepository(db);
    const attempts = new AttemptRepository(db);
    const events = new EventRepository(db);

    const task = createTask("Dark mode", "Implement dark mode", ".");
    tasks.insert(task);

    const session = createSession(task.id, "grok-build");
    sessions.insert(session);

    const attempt = createAttempt(session.id, 1, "Theme switching");
    attempts.insert(attempt);

    return {
        task, session, attempt,
        tasks, sessions, attempts, events
    };
}

describe("Persistent State Engine", () => {
    it("stores related entities correctly", () => {
        const db = openDatabase(":memory:");

        try {
            const f = createFixture(db);

            expect(f.tasks.findById(f.task.id)).toEqual(f.task);
            expect(f.sessions.findByTask(f.task.id)).toEqual([f.session]);
            expect(f.attempts.findBySession(f.session.id)).toEqual([f.attempt]);
        } finally {
            db.close();
        }
    });

    it("preserves event order and metadata", () => {
        const db = openDatabase(":memory:");

        try {
            const f = createFixture(db);

            const first = createEvent(
                f.session.id, null,
                "session.started", "Started"
            );

            const second = createEvent(
                f.session.id, f.attempt.id,
                "file.modified", "File changed",
                "info", { file: "theme.ts" }
            );

            f.events.append(first);
            f.events.append(second);

            expect(f.events.count()).toBe(2);

            expect(f.events.getBySession(f.session.id))
                .toEqual([first, second]);

            expect(f.events.getByAttempt(f.attempt.id))
                .toEqual([second]);
        } finally {
            db.close();
        }
    });

    it("rejects an event linked to the wrong session", () => {
        const db = openDatabase(":memory:");

        try {
            const f = createFixture(db);

            const otherSession = createSession(
                f.task.id, "grok-build"
            );

            f.sessions.insert(otherSession);

            const invalidEvent = createEvent(
                otherSession.id,
                f.attempt.id,
                "attempt.started",
                "Invalid relationship"
            );

            expect(() => f.events.append(invalidEvent))
                .toThrow(/FOREIGN KEY/i);
        } finally {
            db.close();
        }
    });

    it("preserves the complete history after reopening", () => {
        const directory = mkdtempSync(
            join(tmpdir(), "reclaim-history-")
        );

        const path = join(directory, "test.db");

        try {
            const firstDb = openDatabase(path);

            const saved = (() => {
                try {
                    const f = createFixture(firstDb);

                    const event = createEvent(
                        f.session.id,
                        f.attempt.id,
                        "attempt.started",
                        "Persistent event"
                    );

                    f.events.append(event);

                    return {
                        task: f.task,
                        session: f.session,
                        attempt: f.attempt,
                        event
                    };
                } finally {
                    firstDb.close();
                }
            })();

            const secondDb = openDatabase(path);

            try {
                expect(
                    new TaskRepository(secondDb)
                        .findById(saved.task.id)
                ).toEqual(saved.task);

                expect(
                    new SessionRepository(secondDb)
                        .findById(saved.session.id)
                ).toEqual(saved.session);

                expect(
                    new AttemptRepository(secondDb)
                        .findById(saved.attempt.id)
                ).toEqual(saved.attempt);

                expect(
                    new EventRepository(secondDb)
                        .getBySession(saved.session.id)
                ).toEqual([saved.event]);
            } finally {
                secondDb.close();
            }
        } finally {
            rmSync(directory, {
                recursive: true,
                force: true
            });
        }
    });
});
