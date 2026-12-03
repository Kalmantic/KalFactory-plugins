import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, test } from "vitest";
import {
  APP_MAKER_CHECKER_VERIFICATION_RELATIVE,
  applyAppMakerCheckerVerification,
  inspectDocumentation,
  runHostTests,
  validateStoredAppMakerCheckerVerification,
  type AppMakerCheckerVerification,
} from "./app-maker-checker-verification.server";

const directories: string[] = [];
const CAPTURE_DIGEST = "a".repeat(40);

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("app-maker-checker host verification", () => {
  test("rejects an arbitrary Checker JSON object before it can accept a station", async () => {
    const repoRoot = await projectDirectory();
    const applied = await applyAppMakerCheckerVerification({
      repoRoot,
      cwd: repoRoot,
      captureDigest: CAPTURE_DIGEST,
      rawText: "{}",
    });

    expect(JSON.parse(applied.rawText)).toEqual({
      verdict: "reject",
      blocking: [
        "Checker must return verdict accept or reject with blocking[]; no valid verdict was provided.",
      ],
    });
    expect(applied.report?.status).toBe("failed");
    expect(
      JSON.parse(
        await readFile(path.join(repoRoot, APP_MAKER_CHECKER_VERIFICATION_RELATIVE), "utf8"),
      ),
    ).toMatchObject({ status: "failed", captureDigest: CAPTURE_DIGEST });
  });

  test("normalizes an omitted empty blocking list before running the host gate", async () => {
    const repoRoot = await projectDirectory();
    const applied = await applyAppMakerCheckerVerification({
      repoRoot,
      cwd: repoRoot,
      captureDigest: CAPTURE_DIGEST,
      rawText:
        'Checker complete.\n```json\n{"verdict":"accept","summary":"Everything passed."}\n```',
      ports: {
        async runTests() {
          return { ok: false, detail: "Host test sentinel." };
        },
        async inspectBrowser() {
          throw new Error("Browser sentinel");
        },
      },
    });

    expect(applied.report?.findings).toContain("Host test sentinel.");
    expect(applied.report?.findings).not.toContain(
      "Checker must return verdict accept or reject with blocking[]; no valid verdict was provided.",
    );
  });

  test("rejects signature-only PNGs even when a forged report calls them verified", async () => {
    const repoRoot = await projectDirectory();
    const paths = await writeRequiredDocs(repoRoot);
    const evidence = await evidencePaths(repoRoot);
    const tiny = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await writeFile(evidence.wide.absolute, tiny);
    await writeFile(evidence.compact.absolute, tiny);
    await writeReport(repoRoot, verifiedReport(paths, evidence, tiny, tiny));

    const validated = await validateStoredAppMakerCheckerVerification({
      repoRoot,
      captureDigest: CAPTURE_DIGEST,
    });

    expect(validated.ok).toBe(false);
    if (validated.ok) throw new Error("Expected invalid evidence");
    expect(validated.findings).toEqual(
      expect.arrayContaining([
        expect.stringContaining("wide screenshot is invalid: PNG is only 8 bytes"),
        expect.stringContaining("compact screenshot is invalid: PNG is only 8 bytes"),
      ]),
    );
  });

  test("rejects evidence paths that escape the digest-owned artifact directory", async () => {
    const repoRoot = await projectDirectory();
    const paths = await writeRequiredDocs(repoRoot);
    const evidence = await evidencePaths(repoRoot);
    const wide = png(1280, 800);
    const compact = png(390, 844);
    await writeFile(evidence.wide.absolute, wide);
    await writeFile(evidence.compact.absolute, compact);
    const report = verifiedReport(paths, evidence, wide, compact);
    report.browser.wide = {
      ...report.browser.wide!,
      path: "README.md",
      bytes: (await readFile(path.join(repoRoot, "README.md"))).length,
      sha256: sha256(await readFile(path.join(repoRoot, "README.md"))),
    };
    await writeReport(repoRoot, report);

    const validated = await validateStoredAppMakerCheckerVerification({
      repoRoot,
      captureDigest: CAPTURE_DIGEST,
    });

    expect(validated.ok).toBe(false);
    if (validated.ok) throw new Error("Expected escaped evidence to fail");
    expect(validated.findings).toEqual(
      expect.arrayContaining([expect.stringContaining("wide screenshot is not contained")]),
    );
  });

  test("rejects a screenshot whose bytes changed after the verified report was written", async () => {
    const repoRoot = await projectDirectory();
    const paths = await writeRequiredDocs(repoRoot);
    const evidence = await evidencePaths(repoRoot);
    const wide = png(1280, 800);
    const compact = png(390, 844);
    await writeFile(evidence.wide.absolute, wide);
    await writeFile(evidence.compact.absolute, compact);
    await writeReport(repoRoot, verifiedReport(paths, evidence, wide, compact));
    await writeFile(evidence.wide.absolute, Buffer.concat([wide, Buffer.from([0])]));

    const validated = await validateStoredAppMakerCheckerVerification({
      repoRoot,
      captureDigest: CAPTURE_DIGEST,
    });

    expect(validated.ok).toBe(false);
    if (validated.ok) throw new Error("Expected changed evidence to fail");
    expect(validated.findings).toContain("Host wide screenshot digest changed after verification.");
  });

  test("rejects a verified report that no longer names a compact screenshot", async () => {
    const repoRoot = await projectDirectory();
    const paths = await writeRequiredDocs(repoRoot);
    const evidence = await evidencePaths(repoRoot);
    const wide = png(1280, 800);
    const compact = png(390, 844);
    await writeFile(evidence.wide.absolute, wide);
    await writeFile(evidence.compact.absolute, compact);
    const report = verifiedReport(paths, evidence, wide, compact);
    report.browser.compact = null;
    await writeReport(repoRoot, report);

    const validated = await validateStoredAppMakerCheckerVerification({
      repoRoot,
      captureDigest: CAPTURE_DIGEST,
    });

    expect(validated.ok).toBe(false);
    if (validated.ok) throw new Error("Expected missing evidence to fail");
    expect(validated.findings).toContain("Host compact screenshot is missing.");
  });

  test("accepts digest-bound, contained screenshots with real PNG pixel payloads", async () => {
    const repoRoot = await projectDirectory();
    const paths = await writeRequiredDocs(repoRoot);
    const evidence = await evidencePaths(repoRoot);
    const wide = png(1280, 800);
    const compact = png(390, 844);
    await writeFile(evidence.wide.absolute, wide);
    await writeFile(evidence.compact.absolute, compact);
    await writeReport(repoRoot, verifiedReport(paths, evidence, wide, compact));

    const validated = await validateStoredAppMakerCheckerVerification({
      repoRoot,
      captureDigest: CAPTURE_DIGEST,
    });

    expect(validated.ok).toBe(true);
    if (!validated.ok) throw new Error(validated.findings.join("; "));
    expect(validated.report).toMatchObject({
      status: "verified",
      tests: { status: "verified", command: ["npm", "test"] },
      browser: {
        status: "verified",
        primaryInteraction: { observed: true },
        emptyOrErrorState: { observed: true },
      },
      docs: { status: "verified", paths },
    });
  });
});

async function projectDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "app-verification-unit-"));
  directories.push(directory);
  return directory;
}

async function writeRequiredDocs(repoRoot: string): Promise<string[]> {
  const paths = [
    "README.md",
    "openwiki/overview.md",
    "openwiki/design.md",
    "openwiki/test-cases.md",
    "openwiki/tech.md",
  ];
  for (const relative of paths) {
    await mkdir(path.dirname(path.join(repoRoot, relative)), { recursive: true });
    await writeFile(
      path.join(repoRoot, relative),
      `# ${path.basename(relative)}\n\nThis describes the tested and rendered application behavior.\n`,
    );
  }
  return paths;
}

async function evidencePaths(repoRoot: string) {
  const directory = path.join(
    repoRoot,
    ".openfactory",
    "artifacts",
    CAPTURE_DIGEST,
    "app-maker-checker",
  );
  await mkdir(directory, { recursive: true });
  return {
    wide: {
      absolute: path.join(directory, "wide.png"),
      relative: `.openfactory/artifacts/${CAPTURE_DIGEST}/app-maker-checker/wide.png`,
    },
    compact: {
      absolute: path.join(directory, "compact.png"),
      relative: `.openfactory/artifacts/${CAPTURE_DIGEST}/app-maker-checker/compact.png`,
    },
  };
}

function verifiedReport(
  docs: string[],
  evidence: Awaited<ReturnType<typeof evidencePaths>>,
  wide: Buffer,
  compact: Buffer,
): AppMakerCheckerVerification {
  return {
    schemaVersion: 1,
    profile: "app-maker-checker.v1",
    captureDigest: CAPTURE_DIGEST,
    status: "verified",
    tests: { status: "verified", command: ["npm", "test"], detail: "Host npm test passed." },
    browser: {
      status: "verified",
      driver: "chrome-cdp",
      wide: {
        path: evidence.wide.relative,
        width: 1280,
        height: 800,
        bytes: wide.length,
        sha256: sha256(wide),
      },
      compact: {
        path: evidence.compact.relative,
        width: 390,
        height: 844,
        bytes: compact.length,
        sha256: sha256(compact),
      },
      primaryInteraction: { observed: true, detail: "Host observed a persisted state change." },
      emptyOrErrorState: { observed: true, detail: "Host observed an empty state." },
      productLook: "verified",
    },
    docs: { status: "verified", paths: docs },
    findings: [],
  };
}

async function writeReport(repoRoot: string, report: AppMakerCheckerVerification): Promise<void> {
  const file = path.join(repoRoot, APP_MAKER_CHECKER_VERIFICATION_RELATIVE);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
}

function png(width: number, height: number): Buffer {
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    rows[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      rows[offset] = (x * 17 + y * 3) % 256;
      rows[offset + 1] = (x * 5 + y * 13) % 256;
      rows[offset + 2] = (x * 11 + y * 7) % 256;
      rows[offset + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, "ascii");
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return result;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

describe("inspectDocumentation", () => {
  test("records verified docs paths even when the legacy OpenWiki alternatives also exist", async () => {
    const repoRoot = await projectDirectory();
    await writeRequiredDocs(repoRoot);
    const required = [
      "README.md",
      "docs/design.md",
      "docs/test-cases.md",
      "docs/overview.md",
      "docs/tech.md",
      "docs/plan.md",
      "docs/verification.md",
      "docs/handoff.md",
    ];
    await mkdir(path.join(repoRoot, "docs"), { recursive: true });
    for (const relative of required.slice(1))
      await writeFile(
        path.join(repoRoot, relative),
        `# ${relative}\n\nSubstantive evidence for the shipped counter app.\n`,
      );
    await writeFile(path.join(repoRoot, "docs/brief.md"), "stub");
    const result = await inspectDocumentation(repoRoot);
    expect(result.ok).toBe(true);
    expect(result.paths).toEqual(expect.arrayContaining(required));
    expect(result.paths).toContain("openwiki/overview.md");
    expect(result.paths).not.toContain("docs/brief.md");
  });
  test("accepts overlapping pages from docs/ while still reading OpenWiki", async () => {
    const repoRoot = await projectDirectory();
    await mkdir(path.join(repoRoot, "docs"), { recursive: true });
    await mkdir(path.join(repoRoot, "openwiki"), { recursive: true });
    await writeFile(
      path.join(repoRoot, "README.md"),
      "# Focus list\n\nRun with npm start and npm test.\n",
    );
    await writeFile(
      path.join(repoRoot, "docs", "design.md"),
      "# Design\n\nPaper ledger, Georgia, rust ink.\n",
    );
    await writeFile(
      path.join(repoRoot, "docs", "test-cases.md"),
      "# Test cases\n\n## working_app\n\nThen the primary page works.\n",
    );
    await writeFile(
      path.join(repoRoot, "openwiki", "overview.md"),
      "# Overview\n\nA stranger can add a task.\n",
    );
    await writeFile(
      path.join(repoRoot, "openwiki", "tech.md"),
      "# Technical design\n\nNode HTTP on PORT.\n",
    );
    await expect(inspectDocumentation(repoRoot)).resolves.toEqual({
      ok: true,
      paths: [
        "README.md",
        "docs/design.md",
        "docs/test-cases.md",
        "openwiki/overview.md",
        "openwiki/tech.md",
      ],
      findings: [],
    });
  });

  test("requires docs/design.md to cite every attached requirement path as an exact token", async () => {
    const repoRoot = await projectDirectory();
    await writeRequiredDocs(repoRoot);
    const citations = [
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md",
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/category-notes.md",
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/audience.csv",
    ];
    await mkdir(path.join(repoRoot, "docs"), { recursive: true });
    await writeFile(
      path.join(repoRoot, "docs", "design.md"),
      [
        "# Design",
        "",
        `Teacher workflow evidence: \`${citations[0]}\`.`,
        `[Category constraints](${citations[1]}).`,
        `Audience evidence comes from ${citations[2]}.`,
      ].join("\n"),
    );

    await expect(inspectDocumentation(repoRoot, citations)).resolves.toMatchObject({
      ok: true,
      paths: expect.arrayContaining(["docs/design.md"]),
      findings: [],
    });
  });

  test("rejects a legacy design alias when attached requirement citations are required", async () => {
    const repoRoot = await projectDirectory();
    await writeRequiredDocs(repoRoot);
    const required =
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md";

    await expect(inspectDocumentation(repoRoot, [required])).resolves.toMatchObject({
      ok: false,
      paths: expect.not.arrayContaining(["openwiki/design.md"]),
      findings: [
        expect.stringContaining("docs/design.md is missing"),
        expect.stringContaining(required),
      ],
    });
  });

  test.each([
    ["missing", "No attached requirement citation is present."],
    ["a specs alias", "Use `specs/teacher-observations.md` for the design."],
    [
      "the wrong intake id",
      "Use `.openfactory/intake/intake_bbbbbbbbbbbbbbbbbbbbbbbb/uploads/teacher-observations.md`.",
    ],
    [
      "a path superstring",
      "Use `.openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md.bak`.",
    ],
  ])("rejects %s instead of an exact attached requirement citation", async (_label, body) => {
    const repoRoot = await projectDirectory();
    await writeRequiredDocs(repoRoot);
    await mkdir(path.join(repoRoot, "docs"), { recursive: true });
    await writeFile(path.join(repoRoot, "docs", "design.md"), `# Design\n\n${body}\n`);
    const required =
      ".openfactory/intake/intake_aaaaaaaaaaaaaaaaaaaaaaaa/uploads/teacher-observations.md";

    await expect(inspectDocumentation(repoRoot, [required])).resolves.toMatchObject({
      ok: false,
      findings: [expect.stringContaining(required)],
    });
  });
});

describe("runHostTests", () => {
  const at = () => new Date("2026-11-14T10:20:00.000Z");

  async function packageWith(scripts: Record<string, string> | null): Promise<string> {
    const directory = await mkdtemp(path.join(tmpdir(), "host-tests-"));
    directories.push(directory);
    if (scripts) {
      await writeFile(path.join(directory, "package.json"), JSON.stringify({ scripts }));
    }
    return directory;
  }

  test("records that the tests ran, their exit code and when", async () => {
    const passing = await runHostTests(await packageWith({ test: 'node -e ""' }), at);
    expect(passing).toMatchObject({
      ok: true,
      ran: true,
      exitCode: 0,
      ranAt: "2026-11-14T10:20:00.000Z",
    });

    const failing = await runHostTests(
      await packageWith({ test: 'node -e "process.exit(3)"' }),
      at,
    );
    expect(failing).toMatchObject({ ok: false, ran: true, exitCode: 3 });
  });

  test("a repository with nothing to run records that the tests did not run", async () => {
    expect(await runHostTests(await packageWith(null), at)).toMatchObject({
      ok: false,
      ran: false,
      exitCode: null,
    });
    expect(
      await runHostTests(await packageWith({ test: 'echo "Error: no test specified"' }), at),
    ).toMatchObject({ ok: false, ran: false, exitCode: null });
  });
});
