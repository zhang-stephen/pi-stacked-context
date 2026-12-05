import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { parse as parseYaml } from "yaml";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const ciWorkflowPath = path.join(repositoryRoot, ".github", "workflows", "ci.yml");

// Branch release-please creates for the component release PR.
// Its default-token runs expire unapproved, so this exact branch is deliberately
// excluded from pull-request CI.
const releasePleaseHeadBranch = "release-please--branches--master--components--pi-stacked-context";
const ordinaryPullRequestBranches = [
  "master",
  "feature/directory-instructions",
  "fix/windows-paths",
];

const headRefSkipPattern = /!startsWith\(\s*github\.head_ref\s*,\s*'([^']+)'\s*\)/;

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

function readCheckCondition(): string {
  const jobs = readCiWorkflow().jobs;
  assert.ok(isMapping(jobs), "ci.yml must define jobs");
  const check = jobs.check;
  assert.ok(isMapping(check), "ci.yml must define the check job");
  const checkCondition = check.if;
  assert.ok(
    typeof checkCondition === "string",
    "the check job must declare a job-level if condition",
  );
  return checkCondition;
}

describe("release automation CI", () => {
  it("keeps pull request and master push triggers", () => {
    const triggers = readTriggers();

    assert.ok("pull_request" in triggers, "ci.yml must still run on pull requests");
    const push = triggers.push;
    assert.ok(isMapping(push), "ci.yml must still run on pushes");
    assert.deepEqual(push.branches, ["master"], "push CI must stay limited to master");
  });

  it("skips the check job only for the release-please pull request branch", () => {
    const checkCondition = readCheckCondition();

    assert.match(
      checkCondition,
      /github\.event_name\s*!=\s*'pull_request'/,
      "non-pull-request events such as master pushes must still run the check job",
    );
    assert.doesNotMatch(
      checkCondition,
      /github\.actor/g,
      "the skip must target the release-please branch rather than bot actors",
    );

    const match = headRefSkipPattern.exec(checkCondition);
    assert.ok(
      match,
      "the check job must skip the release-please head branch with a negated startsWith guard",
    );
    const skippedHeadPrefix = match[1];
    assert.ok(
      skippedHeadPrefix !== undefined,
      "the guard must name the skipped head branch prefix",
    );
    assert.equal(
      skippedHeadPrefix,
      releasePleaseHeadBranch,
      "the guard must name exactly the release-please head branch",
    );

    for (const branch of ordinaryPullRequestBranches) {
      assert.equal(
        branch.startsWith(skippedHeadPrefix),
        false,
        `ordinary pull request branch ${branch} must still run the check job`,
      );
    }
    assert.equal(
      releasePleaseHeadBranch.startsWith(skippedHeadPrefix),
      true,
      "the release-please pull request branch must be skipped",
    );
  });
});
