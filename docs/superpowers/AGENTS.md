# AGENTS.md -- docs/superpowers

Discipline for spec and plan documents in this directory.

## Reading discipline

- At session start, read `STATUS.md` only. It is a pure index.
- A document's YAML front-matter is authoritative. `STATUS.md` is a derived index kept in sync by the same commit.
- Open a spec or plan only when it is active and relevant, or when current work touches an area covered by a done document.
- When implementing a plan, read its checkboxes and the spec linked by its `spec:` field. Also read the detailed files under root `specs/` listed by that design spec.

## Naming

- Specs: `specs/YYYY-MM-DD-<slug>-design.md`.
- Plans: `plans/YYYY-MM-DD-<slug>.md`.
- A spec and its plan share the same slug. Later phases extend the slug.

## Front-matter schema

- Every spec and plan has `title`, equal to its H1, and `status`: `draft`, `approved`, `in-progress`, `done`, or `superseded`.
- Plans also have `progress: n/m` and `spec: <relative path>`. Use `spec: none` only for plan-only work.
- Specs have `plan:` once a plan exists. Multiple execution phases use a YAML block sequence in execution order.
- `status: superseded` requires `superseded-by: <relative path>`.
- Do not add `created` or `updated`; filenames and Git carry that information.
- `STATUS.md` has no front-matter.

## Status lifecycle

- Spec: `draft` -> `approved` -> `in-progress` -> `done`.
- Plan: created as `in-progress` with `progress: 0/m`; checkboxes and progress advance as implementation tasks land; `done` only after the final release and closeout.
- Update the current task checkbox, plan front-matter, spec status when it changes, and `STATUS.md` when its index changes in the same commit as the implementation work.
- After each serial release, record its evidence in the plan's Release Log with a docs-only commit. This maintenance commit does not require another npm release.
- Done entries in `STATUS.md` are paths only. Completion details live in the plan and Git history.

## Amendments

- Documents with `status: done` are immutable. Never edit, reformat, or clean them up.
- New work that changes a done document needs a new spec and plan linking to the original and listing each changed decision and reason.
- For a non-done document, record a post-approval decision change by striking through the deprecated decision and giving a reason. Do not silently rewrite approved history.
- A non-done plan changed after merge gets an `Amendment (post-merge)` section.

## Execution records

- Ephemeral execution state belongs under `.superpowers/` and is not a durable substitute for the plan.
- The plan is the durable implementation and release record.
- Do not commit a plan or spec before the operator authorizes that documentation commit. The execution baseline commit is the explicit authorization boundary for this repository's initial plan.
