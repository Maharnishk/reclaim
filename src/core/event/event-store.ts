
import type { AgentEvent } from "../../types/event.js";

export class EventStore {
    private events: AgentEvent[] = [];

    append(event: AgentEvent): void {
        this.events.push(structuredClone(event));
    }

    getAll(): AgentEvent[] {
        return structuredClone(this.events);
    }

    getBySession(sessionId: string): AgentEvent[] {
        return structuredClone(
            this.events.filter(
                event => event.sessionId === sessionId
            )
        );
    }

    getByAttempt(attemptId: string): AgentEvent[] {
        return structuredClone(
            this.events.filter(
                event => event.attemptId === attemptId
            )
        );
    }

    count(): number {
        return this.events.length;
    }
}
