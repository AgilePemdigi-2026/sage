# language: en

@sprint1
Feature: Analysis queue, stage runner, and static source analysis
  As a developer
  I want analyses to run sequentially with owner isolation, safe static parsing, and clear stage progress
  So that repository code is never executed and failures never publish partial results

  Scenario: Global worker slot enforces FIFO order and owner isolation
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the first owner enqueues commit "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    And the second owner enqueues commit "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    Then only one global claim is active; FIFO gives the first owner priority, and another owner cannot read the first owner's analysis

  Scenario: Idempotent submission preserves immutable full SHA per owner
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the first owner enqueues key "stable-request" with payload "repo/main/no-explicit-commit" and commit "cccccccccccccccccccccccccccccccccccccccc"
    And the first owner enqueues key "stable-request" with payload "repo/main/no-explicit-commit" and commit "dddddddddddddddddddddddddddddddddddddddd"
    And the second owner submits key "stable-request" with payload "repo/main/no-explicit-commit" and commit "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
    Then the first owner's replay retains the original full SHA, while the same key creates a separate analysis for the second owner

  Scenario: All nine analysis stages complete sequentially in order
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the runner executes nine test handlers in sequence for the first owner's analysis
    Then all nine stage statuses are "COMPLETED" in contract order, with no terminal product result published

  Scenario: Stage failure stops downstream stages and records a safe error code
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the "STATIC_ANALYSIS" handler throws an internal error while the runner executes the claim
    Then the runner fails at stage "STATIC_ANALYSIS" with status "FAILED", stores safe error code "STAGE_HANDLER_FAILED", and leaves downstream stages "PENDING"

  Scenario: Static analyzer extracts JavaScript and PHP declarations without executing target code
    Given an immutable snapshot contains the following source files:
      | path             | source                                                                    |
      | src/App.js       | export class App {}                                                       |
      | src/Contract.php | <?php namespace Acme; interface Contract { public function run(): void; } |
    When the static source analyzer runs on that snapshot
    Then the CCM contains JavaScript and PHP declarations validated against the source bytes

  Scenario: Unsupported files and syntax errors produce partial results safely
    Given an immutable snapshot contains the following source files:
      | path               | source                    |
      | src/good.ts        | export function good() {} |
      | src/bad.ts         | export class {            |
      | src/unsupported.rb | class Unsupported; end    |
    When the static source analyzer runs on that snapshot
    Then the supported source remains analyzed with unsupported source "src/unsupported.rb" excluded for reason "UNSUPPORTED_EXTENSION", and the result has status "partial" when a sibling has a syntax error
