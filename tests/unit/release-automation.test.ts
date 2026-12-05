import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { parse as parseYaml } from "yaml";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const ciWorkflowPath = path.join(repositoryRoot, ".github", "workflows", "ci.yml");

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readCiWorkflow(): Record<string, unknown> {
  const workflow: unknown = parseYaml(readFileSync(ciWorkflowPath, "utf8"));
  assert.ok(isMapping(workflow), "ci.yml must parse to a YAML mapping");
  return workflow;
}

function readTriggers(): Record<string, unknown> {
  const triggers = readCiWorkflow().on;
  assert.ok(isMapping(triggers), "ci.yml must declare workflow triggers");
  return triggers;
}

function readCiWorkflowSource(): string {
  return readFileSync(ciWorkflowPath, "utf8");
}

function readJob(name: string): Record<string, unknown> {
  const jobs = readCiWorkflow().jobs;
  assert.ok(isMapping(jobs), "ci.yml must define jobs");
  const job = jobs[name];
  assert.ok(isMapping(job), `ci.yml must define the ${name} job`);
  return job;
}

describe("release automation CI", () => {
  it("runs only on pushes to master", () => {
    const triggers = readTriggers();

    assert.deepEqual(
      Object.keys(triggers),
      ["push"],
      "ci.yml must declare the master push trigger and no other trigger",
    );
    assert.equal(
      Object.hasOwn(triggers, "pull_request"),
      false,
      "ci.yml must not run on pull requests: default-token workflow runs on release-please branches wait for approval and expire as failed",
    );
    const push = triggers.push;
    assert.ok(isMapping(push), "ci.yml must run on pushes");
    assert.deepEqual(push.branches, ["master"], "push CI must stay limited to master");
  });

  it("keeps every matrix entry without a job-level skip guard", () => {
    const check = readJob("check");

    assert.equal(
      Object.hasOwn(check, "if"),
      false,
      "the check job must not carry a job-level if guard: a skipped job still waits for approval on pull requests",
    );
    assert.equal(
      check["runs-on"],
      "ubuntu-latest",
      "the check job must run on Ubuntu only: Windows path behavior is covered by pure unit tests",
    );
    assert.deepEqual(
      check.strategy,
      {
        "fail-fast": false,
        matrix: { node: ["22", "24", "26"] },
      },
      "the Ubuntu Node 22/24/26 matrix must stay unchanged",
    );
    assert.doesNotMatch(
      readCiWorkflowSource(),
      /windows/i,
      "ci.yml must not declare a Windows runner",
    );
  });
});
