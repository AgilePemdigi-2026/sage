# language: en

Feature: Global analysis queue and ownership isolation
  As a platform operator
  I want analysis jobs to be queued idempotently with strict owner isolation and lease safety
  So that concurrent users cannot interfere with each other's analyses

  @sprint1 @US_QueueAnalysis @SAGE_FR_REP_11 @APP_03 @NFR_05 @issue_9 @database @controlled
  Scenario: Global worker slot enforces FIFO order and owner isolation
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the first owner enqueues commit "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    And the second owner enqueues commit "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    Then only one global claim is active; FIFO gives the first owner priority, and another owner cannot read the first owner's analysis

  @sprint1 @US_IdempotentAnalysisSubmission @SAGE_FR_REP_11 @APP_04 @NFR_05 @issue_8 @database @controlled
  Scenario: Idempotent submission preserves the immutable full SHA per owner
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the first owner enqueues key "stable-request" with payload "repo/main/no-explicit-commit" and commit "cccccccccccccccccccccccccccccccccccccccc"
    And the first owner enqueues key "stable-request" with payload "repo/main/no-explicit-commit" and commit "dddddddddddddddddddddddddddddddddddddddd"
    And the second owner submits key "stable-request" with payload "repo/main/no-explicit-commit" and commit "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
    Then the first owner's replay retains the original full SHA, while the same key creates a separate analysis for the second owner

  @sprint1 @US_QueueLeaseSafety @SAGE_FR_REP_11 @APP_03 @NFR_05 @issue_9 @database @controlled
  Scenario: Expired lease is safely recovered without allowing stale tokens to mutate active jobs
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When two owners enqueue jobs, the first claim expires, and a new worker claims the next job
    Then the old lease token cannot renew or fail the new running job
