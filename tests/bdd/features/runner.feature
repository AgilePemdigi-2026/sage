# language: en

Feature: Nine-stage analysis pipeline persistence
  As a developer
  I want each analysis stage to persist progress deterministically and fail safely on error
  So that I can monitor progress accurately and never receive partial corrupted outputs

  @sprint1 @US_TrackAnalysisProgress @SAGE_FR_ANA_11 @issue_35 @database @controlled
  Scenario: All nine analysis stages complete sequentially in contract order
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the runner executes nine test handlers in sequence for the first owner's analysis
    Then all nine stage statuses are "COMPLETED" in contract order, with no terminal product result published

  @sprint1 @US_TrackAnalysisProgress @SAGE_FR_ANA_11 @APP_11 @issue_35 @database @controlled
  Scenario: Stage failure halts downstream stages and stores a safe error code
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the "STATIC_ANALYSIS" handler throws an internal error while the runner executes the claim
    Then the runner fails at stage "STATIC_ANALYSIS" with status "FAILED", stores safe error code "STAGE_HANDLER_FAILED", and leaves downstream stages "PENDING"

  @sprint1 @US_QueueLeaseSafety @SAGE_FR_ANA_11 @APP_11 @issue_35 @database @controlled
  Scenario: Expired claim lease prevents a stale runner from executing stages
    Given a disposable PostgreSQL database, two owners, and one test repository are available
    When the first owner's claim lease expires before the runner starts a stage
    Then the stale runner invokes no handler, recovery moves the claim, and the old token cannot affect the slot
