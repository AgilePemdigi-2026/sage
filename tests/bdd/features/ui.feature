# language: en

@sprint1 @controlled @browser @issue_5
Feature: Workspace authentication protection
  As a workspace owner
  I want unauthenticated visitors to be redirected to the login page
  So that private analysis data and credentials remain isolated

  @APP_01 @NFR_05
  Scenario: Unauthenticated visitor is redirected from the workspace page to the login page
    Given the browser has no SAGE session cookie
    When I open "/workspace"
    Then I should be on "/login?reason=auth-required&from=workspace"
    And I should see "Please sign in first to open Workspace."
    And no external request was made
