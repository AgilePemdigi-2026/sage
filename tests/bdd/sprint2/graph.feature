# language: en
@sprint2 @srs @controlled @application_browser
Feature: Explore Code Knowledge Graph from a completed analysis
  As a developer
  I want to explore, search, filter, and inspect nodes in the Code Knowledge Graph
  So that I can trace architectural dependencies back to exact source lines

  @B7_4_1 @browser_graph
  Scenario: Open the Code Knowledge Graph from analysis results
    Given I am on "/analyses/{analysisId}"
    When I follow "Open knowledge graph"
    Then I should see "Source code structure"
    And I should see a graph canvas with source nodes and relationships

  @B7_4_2 @browser_graph
  Scenario: Search nodes in the Code Knowledge Graph
    Given I am on "/analyses/{analysisId}/graph"
    When I press "AST Details"
    And I fill in "Search nodes" with "Endpoint"
    Then the available focus nodes should match "Endpoint"

  @B7_4_3 @browser_graph
  Scenario: Filter graph nodes by AST category
    Given I am on "/analyses/{analysisId}/graph"
    When I press "AST Details"
    And I select AST category "Class"
    Then only AST category "Class" should be available for focus

  @B7_4_4 @browser_graph
  Scenario: Inspect a selected node and its source evidence
    Given I am on "/analyses/{analysisId}/graph"
    When I press "AST Details"
    And I select node "Endpoint" from "Select focus node"
    Then the node inspector should show "Endpoint" and its source location

  @B7_4_5 @browser_graph
  Scenario: Handle empty search results and reset graph filters
    Given I am on "/analyses/{analysisId}/graph"
    When I press "AST Details"
    And I fill in "Search nodes" with "missing-node"
    Then I should see "No nodes match the selected query and node types."
    And no graph nodes should be available for focus
    When I press "Reset filters"
    Then the graph focus picker should include node "Endpoint"
