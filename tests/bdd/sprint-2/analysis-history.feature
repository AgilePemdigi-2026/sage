# language: en

@sprint2 @srs @application_browser
Feature: Search and navigate analysis history
  As a developer
  I want to search and reopen my previous analyses
  So that I can revisit saved snapshots without rerunning the pipeline

  @browser_history
  Scenario: Open analysis history and view completed entries
    Given I am on "/analyses/{analysisId}"
    When I follow "History"
    Then I should be on "/workspace/history"
    And my history should show repository "acme/fintech-core" and branch "main"
    And my history should show language "TypeScript" and the completed commit

  @browser_history
  Scenario: Filter analysis history by repository name
    Given I am on "/workspace/history"
    When I search my analysis history for "fintech-core"
    Then my history should show repository "acme/fintech-core" and branch "main"

  @browser_history
  Scenario: Reopen a completed analysis from history
    Given I am on "/workspace/history"
    When I follow "Open"
    Then I should be on the completed analysis detail page
    And the link "Open Code Knowledge" should be available
    And the link "Open TOGAF ADD" should be available

  @browser_history
  Scenario: Show empty state when search query matches no analysis
    Given I am on "/workspace/history"
    When I search my analysis history for "missing-repo"
    Then I should see "No results for “missing-repo”"
    And my history should contain no analysis rows

  @browser_history @empty_history
  Scenario: Show empty history state with a link to select a repository
    Given I am on "/workspace/history"
    And I have no saved analysis
    Then I should see "No analysis history yet"
    And my history should contain no analysis rows
    When I follow "Select repository"
    Then I should be on "/workspace/repositories"
