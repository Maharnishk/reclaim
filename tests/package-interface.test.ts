import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const CANONICAL_APACHE_2_SHA256 =
    "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";

describe("Package interface and license compliance", () => {
    it("declares CLI-first package metadata without exposing an unsupported root JS API", () => {
        const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as Record<string, unknown>;
        expect(pkg.license).toBe("Apache-2.0");
        expect(pkg.main).toBeUndefined();
        expect(pkg.types).toBeUndefined();
        expect(pkg.bin).toEqual({ reclaim: "./dist/cli/index.js" });

        const exportsField = pkg.exports as Record<string, unknown> | undefined;
        expect(exportsField).toBeDefined();
        expect(exportsField?.["."]).toBeUndefined();
        expect(exportsField?.["./package.json"]).toBe("./package.json");

        expect(existsSync(join(ROOT, "src", "index.ts"))).toBe(false);
    });

    it("keeps executable shebang on the CLI entrypoint", () => {
        const cli = readFileSync(join(ROOT, "src", "cli", "index.ts"), "utf8");
        expect(cli.startsWith("#!/usr/bin/env node")).toBe(true);
    });

    it("ships the verbatim canonical Apache License 2.0 text and NOTICE attribution", () => {
        const licenseBytes = readFileSync(join(ROOT, "LICENSE"));
        const digest = createHash("sha256").update(licenseBytes).digest("hex");
        expect(digest).toBe(CANONICAL_APACHE_2_SHA256);

        const notice = readFileSync(join(ROOT, "NOTICE"), "utf8");
        expect(notice).toContain("Copyright 2026 Maharnish");
        expect(notice).toContain("commander");
    });
});
