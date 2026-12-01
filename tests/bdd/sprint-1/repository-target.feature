# language: en

@sprint1
Feature: Repository selection and target validation
  As a developer
  I want to browse authorized repositories and validate a branch or commit target
  So that every analysis is pinned to an immutable repository snapshot

  Scenario: View authorized public and private repositories
    Given repository APIs are controlled for the browser scenario
    When I open "/workspace/repositories" as synthetic account "primary"
    Then I should see the public repository for synthetic account "primary"
    When I press "org-primary"
    Then I should see the authorized private repository for synthetic account "primary"
    And I should see "Private · authorized"
    And the UI has no JavaScript errors or API requests outside the scenario

  Scenario: Search for a non-existent repository and recover on clear
    Given repository APIs are controlled for the browser scenario
    When I open "/workspace/repositories" as synthetic account "primary"
    And I press "org-primary"
    And I fill in "Search loaded App repositories" with "non-existent-repo"
    Then I should see "No matching results on the loaded page."
    When I fill in "Search loaded App repositories" with ""
    Then I should see the authorized private repository for synthetic account "primary"

  Scenario: Validate target using latest branch commit
    Given repository APIs are controlled for the browser scenario
    When I open "/workspace/repositories" as synthetic account "primary"
    And I select the public repository for synthetic account "primary"
    And I select "feature/sprint-one" from "Branch"
    And I fill in "Commit (optional)" with ""
    And I press "Validate target"
    Then I should see "4e2c15d5c357d8a451bd99d4544f111353dcad80"
    And the target request for repository "public" of synthetic account "primary" uses branch "feature/sprint-one" and commit ""
    And no analysis request was made

  Scenario: Validate target using a specific full commit SHA
    Given repository APIs are controlled for the browser scenario
    When I open "/workspace/repositories" as synthetic account "primary"
    And I select the public repository for synthetic account "primary"
    And I select "feature/sprint-one" from "Branch"
    And I fill in "Commit (optional)" with "4e2c15d5c357d8a451bd99d4544f111353dcad80"
    And I press "Validate target"
    Then I should see "4e2c15d5c357d8a451bd99d4544f111353dcad80"
    And the target request for repository "public" of synthetic account "primary" uses branch "feature/sprint-one" and commit "4e2c15d5c357d8a451bd99d4544f111353dcad80"

  Scenario: Retry failed branch retrieval and target validation
    Given repository APIs are controlled for the browser scenario
    And the branch API fails on the first request
    And the target validation API fails on the first request
    When I open "/workspace/repositories" as synthetic account "primary"
    And I select the public repository for synthetic account "primary"
    Then I should see "Branches from GitHub could not be loaded. Please try again."
    When I press "Reload branches"
    Then "Branch" should be set to "main"
    When I press "Validate target"
    Then I should see "Target could not be validated. Please try again."
    When I press "Validate target"
    Then I should see "Target validated"
    And there were "2" target validation requests

  Scenario: Disable target validation when repository has no branches
    Given repository APIs are controlled for the browser scenario
    And the branch API returns an empty list on the first request
    When I open "/workspace/repositories" as synthetic account "primary"
    And I select the public repository for synthetic account "primary"
    Then I should see "This repository has no branches yet. Add a commit on GitHub before selecting a target."
    And the button "Validate target" is disabled
