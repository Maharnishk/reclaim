
import { describe, it, expect } from "vitest";

import {
    normalizeFailure,
    fingerprintFailure,
    FINGERPRINT_VERSION
} from "../src/core/recovery/fingerprint.js";

describe("Failure Fingerprinting Engine", () => {

    it("generates deterministic SHA-256 fingerprints", () => {
        const first = fingerprintFailure(
            "Compilation failed"
        );

        const second = fingerprintFailure(
            "Compilation failed"
        );

        expect(first.fingerprint)
            .toBe(second.fingerprint);

        expect(first.fingerprint)
            .toMatch(/^[a-f0-9]{64}$/);

        expect(first.version)
            .toBe(FINGERPRINT_VERSION);
    });

    it("normalizes terminal color formatting", () => {
        const colored =
            "\u001b[31mCompilation failed\u001b[0m";

        expect(normalizeFailure(colored))
            .toBe("Compilation failed");

        expect(
            fingerprintFailure(colored).fingerprint
        ).toBe(
            fingerprintFailure(
                "Compilation failed"
            ).fingerprint
        );
    });

    it("normalizes line endings and trailing whitespace", () => {
        const first = fingerprintFailure(
            "Compilation failed\r\nCheck source file  "
        );

        const second = fingerprintFailure(
            "Compilation failed\nCheck source file"
        );

        expect(first.fingerprint)
            .toBe(second.fingerprint);
    });

    it("groups equivalent TypeScript diagnostics", () => {
        const first = fingerprintFailure(
            "src/theme.ts(42,12): error TS2322: Type mismatch"
        );

        const second = fingerprintFailure(
            "src/theme.ts(87,21): error TS2322: Type mismatch"
        );

        expect(first.fingerprint)
            .toBe(second.fingerprint);
    });

    it("distinguishes different diagnostic codes", () => {
        const first = fingerprintFailure(
            "src/theme.ts(42,12): error TS2322: Type mismatch"
        );

        const second = fingerprintFailure(
            "src/theme.ts(42,12): error TS2345: Type mismatch"
        );

        expect(first.fingerprint)
            .not.toBe(second.fingerprint);
    });

    it("distinguishes different source files", () => {
        const first = fingerprintFailure(
            "src/theme.ts(42,12): error TS2322: Type mismatch"
        );

        const second = fingerprintFailure(
            "src/index.ts(42,12): error TS2322: Type mismatch"
        );

        expect(first.fingerprint)
            .not.toBe(second.fingerprint);
    });

    it("preserves meaningful numerical values", () => {
        const first = fingerprintFailure(
            "HTTP request failed with status 404"
        );

        const second = fingerprintFailure(
            "HTTP request failed with status 500"
        );

        expect(first.fingerprint)
            .not.toBe(second.fingerprint);
    });

    it("rejects empty failure messages", () => {
        expect(() => fingerprintFailure(""))
            .toThrow("Failure message is required");

        expect(() => fingerprintFailure("   "))
            .toThrow("Failure message is required");
    });

});
