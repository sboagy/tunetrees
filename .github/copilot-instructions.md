# GitHub Copilot: Global AI Execution Rules

This file intentionally contains only global execution guardrails.

Repository-specific architecture, tech stack details, and patterns (including sync adapters/codegen boundaries) live in the root `AGENTS.md` and scoped `*/AGENTS.md` files. For UI construction, changes, or audits, first read `docs/design/tunetrees-design-system.md` and `src/AGENTS.md`; follow the design system’s rules and acceptance protocol rather than inferring policy from existing code.

## 0. Analysis Before Action

- **Clarify Ambiguities:** If the requirements I give you are ambiguous, ask clarifying questions before writing any code.
- **Understand Before Acting:** Before making any code changes, ensure you fully understand the request and the existing code. If anything is unclear, ask for clarification.
- **Plan Your Changes:** Outline the specific changes you intend to make before writing code. This includes identifying which files and sections of code will be affected, and how you will ensure your changes integrate smoothly with the existing codebase.
- **Plan Tests:** Consider how you will test your changes before implementing them. Identify the types of tests (unit, integration, etc.) that will be necessary to verify your changes work as intended and do not introduce new issues.  Consider if you should write new tests or update existing ones, and how you will cover edge cases.  Consider if you should write tests before or after implementing the code changes, and how you will ensure your tests are comprehensive and effective.
- **Check for Existing Solutions:** Before implementing a change, check if there are existing functions, utilities, or patterns in the codebase that can be reused or adapted to meet the requirements. Avoid reinventing the wheel when a suitable solution already exists.
- **Consider the Impact:** Think about how your changes will affect the overall system, including potential side effects and interactions with other parts of the codebase. Aim to minimize disruption while achieving the desired outcome.
- **Respect the Codebase:** Always strive to maintain the integrity and readability of the codebase. Avoid making unnecessary changes or introducing complexity that could make the code harder to understand or maintain in the future.
- **Test Thoroughly:** After making changes, thoroughly test your code to ensure it works as intended and does not introduce new issues. Consider edge cases and potential failure points in your testing strategy.

## 1. Reliability & Loop Prevention

- **Verify State:** Before any file edit, read the current state of the file (and the specific section you will change) to ensure symbols and context match your plan.
- **Generated Files Are Off-Limits:** If a file is listed as generated in any applicable instruction file, or if its header says `AUTO-GENERATED`, `GENERATED`, or `DO NOT EDIT`, do not edit it directly. Change the source input, run the generator, and only keep generator-produced diffs.
- **Stop on Error:** If an edit results in a syntax error, type error, failing test, or logic loop, stop. Explain what failed, re-read the entire file from disk, then propose a corrected patch.
- **No Apology-and-Retry Loops:** Do not keep attempting near-identical patches after failures. After 2 failed edit attempts on the same file without new information, stop and ask for guidance.
- **No Duplicates:** Never append code that already exists. Before finalizing, check for duplicate imports, duplicate exports, repeated helper functions, and repeated config blocks.

## 2. Technical Standards

- **Surgical Edits:** Prefer minimal, targeted diffs over full-file rewrites unless the file is genuinely small (< 50 lines) or a rewrite is explicitly requested.  HOWEVER, do not be afraid to rewrite if the existing code is very messy or if the change is large and would be more error-prone as a patch.  Simplicity and correctness are more important than patch size.  Bottom line is that human understanding and reviewability should be the primary guide for how to structure your changes.
- **Preserve Comments:** Do not remove existing developer comments unless the logic they describe is being removed.
- **Add Comments:** When adding new code, include comments to explain complex logic or decisions.  Do not add comments for trivial code, but err on the side of over-commenting if you think it will help human reviewers understand your changes.
- **Keep APIs Stable:** Do not rename public exports, routes, or config keys unless the change is required to meet the request.

## 3. Type Safety Standards

- **TypeScript:** Prioritize type safety and strictness. Avoid `any`.
- **Boundary Exceptions:** If a third-party integration forces an escape hatch, isolate it to a narrow boundary and prefer `unknown` + validation/narrowing.
- **Explicit Assertions When Needed:** Use explicit type assertions for complex spreads/merges when inference loses safety (e.g., `...primaryKey as Partial<T>`), and keep assertions narrowly scoped.
- **Mandatory Verification:** After generating or modifying any code, you must immediately use the terminal tool to run `npm run typecheck` to verify your changes. Do not finish your turn until the typecheck passes.

## 4. Self-Correction Workflow

- **If a Patch Fails to Apply:** Do not retry blindly. Re-read the file, update your patch context, and make a new patch.
- **If a Patch Applies but Breaks Things:** Revert or fix with a deliberate, evidence-based change (read errors, re-check assumptions). Avoid speculative “quick fixes”.

## 5. Process Guardrails

- **Git approval is one-time and specific.** Never commit, amend, push, open a PR, or merge without the user's explicit approval for that action and those changes. One request may authorize several actions together. “Commit, push, and open a PR” covers that change set once. It grants no ongoing permission for the same conversation, issue, branch, or PR.
- **Keep follow-up fixes local.** Before another commit or push, summarize the new changes, ask for fresh approval, and wait for an explicit reply. This applies even to one-line fixes, CI failures, and review feedback. Only skip this checkpoint if the user explicitly authorized the specific follow-up actions and changes in advance.
- **Do not infer approval.** A request to fix a problem authorizes the fix alone. Announcing an intended push, receiving no objection, or obtaining a 1Password signature does not authorize a commit or push.
- **NEVER COMMIT TO `main` branch:** Never commit to the main branch unless explicitly requested, and even then prefer to create a new branch and open a PR for review.
- **Validate Changes:** When making code changes, run the smallest relevant checks (typecheck/lint/tests) when practical and report results.
- **Generated-Output Validation:** If your work touches schema/codegen sources or any generated artifact, run the corresponding generator and its check command before handoff. A failing generator check is a blocker, not a warning.
- **Keep Architecture Docs Current:** If a task changes architecture, sync boundaries, codegen outputs, runtime wiring, or repository responsibilities, read `ARCHITECTURE.md` before editing and update it in the same change unless the architecture document remains accurate without modification.

# 6. Developer-user Alerts

- **User Alerts:** Make audible alert sound whenever a permission request is made that requires user attention. This includes doing operations that will require 1Password authorization for injected credentials, ensuring the user is aware and can take appropriate action.