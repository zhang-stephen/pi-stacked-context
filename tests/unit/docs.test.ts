import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { parse as parseYaml } from "yaml";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const superpowersRoot = path.join(repositoryRoot, "docs", "superpowers");
const specsRoot = path.join(superpowersRoot, "specs");
const plansRoot = path.join(superpowersRoot, "plans");
const mainSpecPath = path.join(specsRoot, "2026-12-05-resource-pipelines.md");
const mainPlanPath = path.join(plansRoot, "2026-12-05-resource-pipelines.md");
const statusPath = path.join(superpowersRoot, "STATUS.md");

const approvedStatuses = new Set(["draft", "approved", "in-progress", "done", "superseded"]);
const step8Pattern = /^- \[( |x)\] \*\*Step 8: Commit the functional milestone\*\*$/gm;

interface Document {
  readonly filePath: string;
  readonly relativePath: string;
  readonly frontMatter: Record<string, unknown>;
  readonly content: string;
  readonly body: string;
}

function toDocumentPath(filePath: string): string {
  return path.relative(repositoryRoot, filePath).split(path.sep).join(path.posix.sep);
}

function parseDocument(filePath: string): Document {
  const content = readFileSync(filePath, "utf8");
  const match = /^---\n([\s\S]*?)\n---\n/.exec(content);
  assert.ok(match, `${toDocumentPath(filePath)} must start with YAML front matter`);
  const parsed: unknown = parseYaml(match[1] ?? "");
  assert.ok(
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
    `${toDocumentPath(filePath)} front matter must be a YAML mapping`,
  );
  return {
    filePath,
    relativePath: toDocumentPath(filePath),
    frontMatter: parsed as Record<string, unknown>,
    content,
    body: content.slice(match[0].length),
  };
}

function listMarkdownFiles(directory: string): string[] {
  const targets: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    assert.ok(
      entry.isFile() && entry.name.endsWith(".md"),
      `${toDocumentPath(target)} must be a flat Markdown file`,
    );
    targets.push(target);
  }
  return targets.sort();
}

function listDocuments(directory: string): Document[] {
  return listMarkdownFiles(directory).map(parseDocument);
}

function readStringField(document: Document, field: string): string {
  const value = document.frontMatter[field];
  assert.equal(
    typeof value,
    "string",
    `${document.relativePath} must declare a string ${field} field`,
  );
  return value as string;
}

function readProgress(document: Document): { numerator: number; denominator: number } {
  const progress = readStringField(document, "progress");
  const match = /^(\d+)\/(\d+)$/.exec(progress);
  assert.ok(match, `${document.relativePath} progress must look like n/m, got ${progress}`);
  return { numerator: Number(match[1]), denominator: Number(match[2]) };
}

function countCheckedStep8(milestonePlans: readonly Document[]): number {
  return milestonePlans.filter((plan) => {
    let checked = false;
    let found = false;
    for (const match of plan.content.matchAll(step8Pattern)) {
      found = true;
      checked = match[1] === "x";
    }
    assert.ok(found, `${plan.relativePath} must contain a Step 8 commit checkbox`);
    const progress = readProgress(plan);
    assert.equal(progress.denominator, 1, `${plan.relativePath} must track one functional commit`);
    assert.equal(
      progress.numerator,
      checked ? 1 : 0,
      `${plan.relativePath} progress must match its Step 8 checkbox`,
    );
    return checked;
  }).length;
}

function readPlanLinks(): string[] {
  const mainSpec = parseDocument(mainSpecPath);
  const planLinks = mainSpec.frontMatter.plan;
  assert.ok(Array.isArray(planLinks), "the main spec must list its plans as a YAML block sequence");
  return planLinks.map((entry) => {
    assert.equal(typeof entry, "string", "main spec plan entries must be paths");
    return entry as string;
  });
}

function readStatusEntries(heading: string): string[] {
  const lines = readFileSync(statusPath, "utf8").split("\n");
  const startIndex = lines.findIndex((line) => line.trim() === `## ${heading}`);
  assert.notEqual(startIndex, -1, `STATUS.md must contain a ${heading} section`);
  const entries: string[] = [];
  for (const line of lines.slice(startIndex + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("## ")) {
      break;
    }
    if (trimmed === "" || trimmed === "None.") {
      continue;
    }
    const match = /^- (spec|plan): `([^`]+)`$/.exec(trimmed);
    assert.ok(match, `STATUS.md ${heading} entries must be path-only, got: ${trimmed}`);
    const documentedPath = match[2];
    assert.ok(documentedPath, `STATUS.md ${heading} entry is missing a path: ${trimmed}`);
    entries.push(documentedPath);
  }
  return entries.sort();
}

describe("superpowers documentation index", () => {
  it("keeps specs and plans flat", () => {
    const specFiles = listMarkdownFiles(specsRoot);
    const planFiles = listMarkdownFiles(plansRoot);

    assert.ok(specFiles.length > 0, "expected at least one spec document");
    assert.ok(planFiles.length > 0, "expected at least one plan document");
  });

  it("keeps front-matter titles aligned with H1 headings and statuses approved", () => {
    for (const document of [...listDocuments(specsRoot), ...listDocuments(plansRoot)]) {
      const heading = /^# (.+)$/m.exec(document.body);
      assert.ok(heading, `${document.relativePath} must contain an H1 heading`);
      assert.equal(
        readStringField(document, "title"),
        (heading[1] ?? "").trim(),
        `${document.relativePath} title must match its H1 heading`,
      );
      const status = readStringField(document, "status");
      assert.ok(
        approvedStatuses.has(status),
        `${document.relativePath} uses unsupported status ${status}`,
      );
    }
  });

  it("links every plan to the main spec and every domain spec to its governing plan", () => {
    const planLinks = readPlanLinks();
    for (const planLink of planLinks) {
      const planFile = path.resolve(specsRoot, planLink);
      assert.ok(existsSync(planFile), `main spec plan link ${planLink} must resolve`);
      const plan = parseDocument(planFile);
      assert.equal(
        path.resolve(path.dirname(planFile), readStringField(plan, "spec")),
        mainSpecPath,
        `${plan.relativePath} must link back to the main spec`,
      );
    }

    for (const spec of listDocuments(specsRoot)) {
      if (spec.filePath === mainSpecPath) {
        continue;
      }
      const governingPlan = readStringField(spec, "plan");
      assert.equal(
        path.resolve(path.dirname(spec.filePath), governingPlan),
        mainPlanPath,
        `${spec.relativePath} must defer to the main plan`,
      );
    }
  });

  it("keeps progress counters aligned with the Step 8 commit checkboxes", () => {
    const mainPlan = parseDocument(mainPlanPath);
    const planLinks = readPlanLinks();
    const milestonePlans = planLinks
      .map((planLink) => path.resolve(specsRoot, planLink))
      .filter((planFile) => planFile !== mainPlanPath)
      .map(parseDocument);

    assert.equal(milestonePlans.length, 4, "the main spec must list exactly four milestone plans");

    const progress = readProgress(mainPlan);
    assert.equal(progress.denominator, 4, "the main plan must track four functional milestones");
    assert.equal(
      progress.numerator,
      countCheckedStep8(milestonePlans),
      "the main plan numerator must equal the number of committed milestones",
    );
  });

  it("keeps STATUS.md in sync with front matter", () => {
    const expectedActive: string[] = [];
    const expectedDone: string[] = [];
    for (const document of [...listDocuments(specsRoot), ...listDocuments(plansRoot)]) {
      if (readStringField(document, "status") === "done") {
        expectedDone.push(document.relativePath);
      } else {
        expectedActive.push(document.relativePath);
      }
    }

    assert.deepEqual(readStatusEntries("Active"), expectedActive.sort());
    assert.deepEqual(readStatusEntries("Done"), expectedDone.sort());
  });
});
