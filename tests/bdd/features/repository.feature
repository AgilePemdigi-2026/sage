# language: en

@sprint1 @controlled @browser @issue_7 @issue_66
Feature: Repository selection and analysis target validation
  As a developer
  I want to browse authorized repositories, choose a branch and optional commit, and validate the target
  So that my architecture analysis is pinned to an exact repository snapshot

  @US_REP_01 @SAGE_FR_REP_01
  Scenario: Authorized public and private repositories are listed for an account
    Given repository APIs are controlled for the browser scenario
    When I open "/workspace/repositories" as synthetic account "primary"
    Then I should see the public repository for synthetic account "primary"
    When I press "org-primary"
    Then I should see the authorized private repository for synthetic account "primary"
    And I should see "Private · authorized"
    And the UI has no JavaScript errors or API requests outside the scenario

  @US_REP_01 @SAGE_FR_REP_13
  Scenario: Searching for a non-existent repository shows an empty result and recovers when cleared
    Given repository APIs are controlled for the browser scenario
    When I open "/workspace/repositories" as synthetic account "primary"
    And I press "org-primary"
    When I fill in "Search loaded App repositories" with "non-existent-repo"
    Then I should see "No matching results on the loaded page."
    When I fill in "Search loaded App repositories" with ""
    Then I should see the authorized private repository for synthetic account "primary"
    And the UI has no JavaScript errors or API requests outside the scenario

  @US_REP_02 @SAGE_FR_REP_08
  Scenario: Select a repository and branch without specifying a commit SHA
    Given repository APIs are controlled for the browser scenario
    When I open "/workspace/repositories" as synthetic account "primary"
    And I select the public repository for synthetic account "primary"
    And I select "feature/sprint-one" from "Branch"
    And I fill in "Commit (optional)" with ""
    And I press "Validate target"
    Then I should see "4e2c15d5c357d8a451bd99d4544f111353dcad80"
    And the target request for repository "public" of synthetic account "primary" uses branch "feature/sprint-one" and commit ""
    And no analysis request was made
    And the UI has no JavaScript errors or API requests outside the scenario

  @US_REP_02 @SAGE_FR_REP_07
  Scenario: Select a repository with a specific full commit SHA
    Given repository APIs are controlled for the browser scenario
    When I open "/workspace/repositories" as synthetic account "primary"
    And I select the public repository for synthetic account "primary"
    And I select "feature/sprint-one" from "Branch"
    And I fill in "Commit (optional)" with "4e2c15d5c357d8a451bd99d4544f111353dcad80"
    And I press "Validate target"
    Then I should see "4e2c15d5c357d8a451bd99d4544f111353dcad80"
    And the target request for repository "public" of synthetic account "primary" uses branch "feature/sprint-one" and commit "4e2c15d5c357d8a451bd99d4544f111353dcad80"
    And no analysis request was made
    And the UI has no JavaScript errors or API requests outside the scenario

  @US_REP_02 @SAGE_FR_REP_05 @SAGE_FR_REP_09
  Scenario: Branch retrieval and target validation failures can be retried
    Given repository APIs are controlled for the browser scenario
    And the branch API fails on the first request
    And the target validation API fails on the first request
    When I open "/workspace/repositories" as synthetic account "primary"
    And I select the public repository for synthetic account "primary"
    Then I should see "Branches from GitHub could not be loaded. Please try again."
    And I should see "Reload branches"
    When I press "Reload branches"
    Then "Branch" should be set to "main"
    When I press "Validate target"
    Then I should see "Target could not be validated. Please try again."
    And "Branch" should be set to "main"
    When I press "Validate target"
    Then I should see "Target validated"
    And there were "2" target validation requests
    And no analysis request was made
    And the UI has no JavaScript errors or API requests outside the scenario

  @US_REP_01 @SAGE_FR_REP_01
  Scenario: Public repository list failure can be retried
    Given repository APIs are controlled for the browser scenario
    And the public repository list API fails on the first request
    When I open "/workspace/repositories" as synthetic account "primary"
    Then I should see "Public repository list is temporarily unavailable. Please try again."
    And I should see "Try again"
    When I press "Try again"
    Then I should see the public repository for synthetic account "primary"
    And the public repository list recovered after its retry
    And the UI has no JavaScript errors or API requests outside the scenario

  @US_REP_02 @SAGE_FR_REP_05 @SAGE_FR_REP_09
  Scenario: Empty branch list disables target validation until branches exist
    Given repository APIs are controlled for the browser scenario
    And the branch API returns an empty list on the first request
    When I open "/workspace/repositories" as synthetic account "primary"
    And I select the public repository for synthetic account "primary"
    Then I should see "This repository has no branches yet. Add a commit on GitHub before selecting a target."
    And the button "Validate target" is disabled
