# language: en

@sprint1
Feature: GitHub authentication and workspace protection
  As a developer
  I want to sign in with GitHub and keep workspace pages protected
  So that my account credentials and analyses stay isolated

  Scenario: Developer denies GitHub permission and sees a retryable login page
    Given I am on "/"
    When I press "Sign in"
    Then I should be on "/login"
    And I should see "Sign in with GitHub"
    And the button "Sign in with GitHub" is enabled
    And no OAuth authorization request or external request was started
    When the controlled GitHub denial callback is returned
    Then I should be on "/login?error=denied"
    And I should see "GitHub access request was cancelled. You can start signing in again anytime."
    And the button "Sign in with GitHub" is enabled
    And the denial response exposes no OAuth state and starts no authorization request

  Scenario: Unauthenticated visitor is redirected from workspace to login
    Given the browser has no SAGE session cookie
    When I open "/workspace"
    Then I should be on "/login?reason=auth-required&from=workspace"
    And I should see "Please sign in first to open Workspace."
    And no external request was made
