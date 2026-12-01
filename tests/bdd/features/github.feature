# language: en

@sprint1 @controlled @browser @issue_5
Feature: GitHub authentication permission denial and retry
  As a developer
  I want to receive a clear message and retry option if I cancel GitHub access
  So that I can safely reconnect my GitHub account at any time

  @US_GH_01 @SAGE_FR_GH_08 @SAGE_FR_GH_10
  Scenario: Developer denies GitHub access permission and retries login
    Given I am on "/"
    When I press "Sign in"
    Then I should be on "/login"
    And I should see "Sign in with GitHub"
    And the button "Sign in with GitHub" is enabled
    And no OAuth authorization request or external request was started
    When the controlled GitHub denial callback is returned
    Then I should be on "/login?error=denied"
    And I should see "GitHub access request was cancelled. You can start signing in again anytime."
    And I should see "Sign in with GitHub"
    And the button "Sign in with GitHub" is enabled
    And the denial response exposes no OAuth state and starts no authorization request
