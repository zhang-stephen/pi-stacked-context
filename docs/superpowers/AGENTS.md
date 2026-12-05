# AGENTS.md -- docs/superpowers

Discipline for spec and plan documents in this directory.

## Reading discipline

- At session start, read `STATUS.md` only. It is a pure index.
- A document's YAML front-matter is authoritative. `STATUS.md` is a derived index kept in sync by the same commit.
- Open a spec or plan only when it is active and relevant, or when current work touches an area covered by a done document.
- When implementing a milestone plan, read that plan, its linked spec, and the parent plan's shared constraints. Do not read unrelated done documents.

## Flat layout and semantic naming

- Specs are flat files directly under `specs/`. Plans are flat files directly under `plans/`.
- Do not create subdirectories under `specs/` or `plans/`.
- Use `specs/YYYY-MM-DD-<semantic-slug>.md` and `plans/YYYY-MM-DD-<semantic-slug>.md`.
- The slug names a capability, behavior, or change such as `configured-skill-discovery` or `directory-instructions`.
- Do not use the repository name as the slug, a bare execution number, or `design`/`implementation` suffixes. The directory and front-matter already identify the document role.
- The main spec and main plan share `resource-pipelines`. Milestone plans use their capability slugs and link back to that main spec.

## Front-matter schema

- Every spec and plan has `title`, equal to its H1, and `status`: `draft`, `approved`, `in-progress`, `done`, or `superseded`.
- Plans also have `progress: n/m` and one `spec: <relative path>`. Use `spec: none` only for plan-only work.
- The main plan tracks functional milestones with `progress: n/4`. Each milestone plan tracks its functional commit with `progress: n/1`.
- The main spec lists the main plan and milestone plans as a YAML block sequence in execution order; every listed plan links back to the main spec through `spec:`.
- Each migrated domain spec uses `plan:` to identify its governing execution entry point. Its detailed behavior is linked normatively by the main spec rather than forming another execution pair.
- `status: superseded` requires `superseded-by: <relative path>`.
- Do not add `created` or `updated`; filenames and Git carry that information.
- `STATUS.md` has no front-matter.

## Status lifecycle and synchronization

- Spec: `draft` -> `approved` -> `in-progress` -> `done`.
- Plan: created as `in-progress`; checkboxes and progress advance as work lands; a milestone plan becomes `done` only after its release is verified and recorded.
- Update changed files, task checkboxes, front-matter, and `STATUS.md` in the same commit. Never leave STATUS referring to renamed, missing, or stale documents.
- After each serial release, record its evidence in the main plan's Release Log, mark the milestone plan done, and move its STATUS entry to Done with a docs-only commit.
- Final closeout marks all related specs and plans done and moves every Active entry to Done.
- STATUS Active and Done entries are paths only. Completion details live in plans and Git history.

## Amendments

- Documents with `status: done` are immutable. Never edit, reformat, or clean them up.
- New work that changes a done document needs new semantically named specs and plans linking to the original and listing each changed decision and reason.
- For a non-done document, record a post-approval decision change by striking through the deprecated decision and giving a reason. Do not silently rewrite approved history.
- A non-done plan changed after merge gets an `Amendment (post-merge)` section.

## Execution records

- Ephemeral execution state belongs under `.superpowers/` and is not a durable substitute for the plan.
- The flat plan files are the durable implementation and release records.
- Do not commit a plan or spec before operator authorization. The execution baseline commit is the explicit authorization boundary for this repository's initial plans.
