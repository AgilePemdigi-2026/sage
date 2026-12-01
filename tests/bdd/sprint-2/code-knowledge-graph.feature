# language: en

@sprint2 @srs @application_browser
Feature: Explore Code Knowledge Graph
  As a developer
  I want to search, filter, and inspect nodes in the Code Knowledge Graph
  So that I can trace architectural dependencies back to exact source lines

  @browser_graph
  Scenario: Open the Code Knowledge Graph from analysis results
    Given I am on "/analyses/{analysisId}"
    When I follow "Open knowledge graph"
    Then I should see "Source code structure"
    And I should see a graph canvas with source nodes and relationships

  @browser_graph
  Scenario: Search nodes by name in AST Details mode
    Given I am on "/analyses/{analysisId}/graph"
    When I press "AST Details"
    And I fill in "Search nodes" with "Endpoint"
    Then the available focus nodes should match "Endpoint"

  @browser_graph
  Scenario: Filter graph nodes by AST category
    Given I am on "/analyses/{analysisId}/graph"
    When I press "AST Details"
    And I select AST category "Class"
    Then only AST category "Class" should be available for focus

  @browser_graph
  Scenario: Inspect a selected node and its source evidence
    Given I am on "/analyses/{analysisId}/graph"
    When I press "AST Details"
    And I select node "Endpoint" from "Select focus node"
    Then the node inspector should show "Endpoint" and its source location

  @browser_graph
  Scenario: Show empty state when search matches no node and recover on reset
    Given I am on "/analyses/{analysisId}/graph"
    When I press "AST Details"
    And I fill in "Search nodes" with "missing-node"
    Then I should see "No nodes match the selected query and node types."
    And no graph nodes should be available for focus
    When I press "Reset filters"
    Then the graph focus picker should include node "Endpoint"
