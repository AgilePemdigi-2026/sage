# language: en

@sprint3 @semantic
Feature: Semantic extraction and review overlay corrections
  As a software architect
  I want deterministic semantic extraction with versioned display corrections
  So that architecture baselines stay grounded in source evidence without fabricating unsupported flows

  Scenario: Extract source-backed endpoint and decision from a Next.js fixture
    Given the semantic source fixture "nextjs"
    When I extract the semantic model
    Then the model contains the feature "Checkin"
    And the model contains a "decision" node
    And every relationship references existing nodes and source evidence
    And a helper file is not a main knowledge graph node

  Scenario: Extract backend flows from a Laravel fixture without inventing frontend screens
    Given the semantic source fixture "laravel"
    When I extract the semantic model
    Then the model contains a "decision" node
    And every relationship references existing nodes and source evidence
    And no frontend screen is invented for the backend fixture

  Scenario: Rename a feature in the review overlay without mutating immutable source facts
    Given the semantic source fixture "nextjs"
    When I extract the semantic model
    And I rename the first feature to "Mood check-in"
    Then the projected feature is named "Mood check-in"
    And the source evidence and relationships remain unchanged
    And the export cache separates revision "0" from revision "1"
