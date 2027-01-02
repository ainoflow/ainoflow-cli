# Project Profile

> Filled from the repository for the intelligence-dev-packs `core` pack. Skills resolve each value in order: this
> profile, then auto-detection, then asking once. Values marked `TODO(owner)` could not be detected and are left
> for the owner to set. Plain `key: value` lines only.

## Branching

- default_branch: main              <!-- detected: origin/HEAD -> origin/main -->
- integration_branch: none          <!-- trunk-based on main -->
- branch_prefixes: feature/, bugfix/, hotfix/
- update_strategy: merge
- conflict_skill: git-resolve-conflicts
- protected_branches: main          <!-- the owner forbids rewriting main; code lands through a pull request -->
- direct_lane: none                 <!-- nothing is pushed straight to main -->

## Commits

- commit_style: pack-default        <!-- one line, capital first letter, past tense, no prefixes -->
- reference_ids: none
- artifact_language: english        <!-- everything in the repository is English; see source-language-english -->
- regenerate: intelligence sync     <!-- AGENTS.md is generated from intelligence/ and committed -->

## Verification

- typecheck: none                   <!-- plain JavaScript; every module is loaded by its tests -->
- lint: none
- test: npm test                    <!-- scripts/check-repo.mjs, then node --test over test/*.test.mjs -->
- verify: none                      <!-- CI runs npm test and npm run test:pack on Ubuntu and Windows -->
- coverage_gate: none               <!-- every module in lib/ has its test file; no numeric threshold -->
- verify_section: Manual Verification
- qa_env: local                     <!-- a command-line tool: steps run in a checkout or from the packed tarball -->
- app_run: none
- app_url: none
- code_review_skill: auto
- qa_checks: auto
- digest_exclude: none

## Workspace

- handoff_dir: auto
- secrets_file: none                <!-- no credentials in the repository: keys live only in ~/.config/ainoflow -->

## Delivery flow

- flow_intake: auto
- flow_implement: auto
- flow_approvals: per-gate
- worktree_policy: auto
- worktree_root: auto
- worktree_create: none
- worktree_remove: none
- flow_queue: none
- to_base_command: none

## Pull requests

- cli: gh                           <!-- detected: origin is github.com/ainoflow/ainoflow-cli -->
- pr_target: auto
- merge_method: squash              <!-- the owner merges; one pull request is one change in main -->
- pr_template: auto                 <!-- .github/PULL_REQUEST_TEMPLATE.md -->
- pr_risk_size: off
- pr_size_thresholds: small <= 5 files & 50 lines; large >= 20 files or 400 lines; else medium
- pr_risk_globs: none
- pr_success_factors: ai:verified, ai:reviewed
- max_pr_rounds: 3
- draft_ready: finalize
- delete_local_branch: true
- delete_remote_branch: false
- post_merge: none

## Releases

- release_flow: tag-on-default
- release_cut: release-pr           <!-- release/x.y.z branch -> pull request -> merge -> the owner tags the merge commit -->
- release_review: none
- manual_apply_globs: none
- drift_check: none
- changelog: continuous             <!-- every change adds a line under ## [Unreleased]; a release turns it into ## [x.y.z] -->
- release_docs: none
- release_artifact: github-release  <!-- publishing the GitHub Release runs .github/workflows/release.yml -->
- release_notes: changelog-section
- tagger: maintainer                <!-- only the owner sets v* tags and publishes releases -->
- version_source: package.json
- tag_format: vX.Y.Z                <!-- vX.Y.Z-rc.N for a release candidate -->

## Documentation

<!-- The spec pack is not installed: the specification and decisions of the command live in
     ainoflow/ainoflow-skills (docs/specs/integration.md, docs/decisions/). This repository keeps README.md,
     CHANGELOG.md, CONTRIBUTING.md and SECURITY.md. -->
- defect_log: tracker

## Tracker

- tracker: github
- tracker_cli: gh
- tracker_item_ref: #123
- tracker_writes: none
