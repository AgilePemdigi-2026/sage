# language: en
@sprint2 @srs @controlled @application_browser
Feature: Search and navigate analysis history
  As a developer
  I want to browse, search, and reopen my completed analyses
  So that I can revisit previous snapshots without rerunning the pipeline

  @B7_6_1 @browser_history
  Scenario: Navigate to analysis history and view completed entries
    Given I am on "/analyses/{analysisId}"
    When I follow "History"
    Then I should be on "/workspace/history"
    And my history should show repository "acme/fintech-core" and branch "main"
    And my history should show language "TypeScript" and the completed commit

  @B7_6_2 @browser_history
  Scenario: Filter analysis history by repository query
    Given I am on "/workspace/history"
    When I search my analysis history for "fintech-core"
    Then my history should show repository "acme/fintech-core" and branch "main"

  @B7_6_3 @browser_history
  Scenario: Reopen a completed analysis from the history list
    Given I am on "/workspace/history"
    When I follow "Open"
    Then I should be on the completed analysis detail page
    And the link "Open Code Knowledge" should be available
    And the link "Open TOGAF ADD" should be available

  @B7_6_4 @browser_history
  Scenario: Display an empty state when a history query matches no analysis
    Given I am on "/workspace/history"
    When I search my analysis history for "missing-repo"
    Then I should see "No results for “missing-repo”"
    And my history should contain no analysis rows

  @B7_6_5 @browser_history @empty_history
  Scenario: Display an empty history state with a link to select a repository
    Given I am on "/workspace/history"
    And I have no saved analysis
    Then I should see "No analysis history yet"
    And my history should contain no analysis rows
    When I follow "Select repository"
    Then I should be on "/workspace/repositories"
