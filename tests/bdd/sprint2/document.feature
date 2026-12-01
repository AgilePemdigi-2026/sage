# language: en
@sprint2 @srs @controlled @application_browser
Feature: Read and export Architecture Definition Document
  As a software architect
  I want to read and export the generated Architecture Definition Document
  So that I can review, validate, and share evidence-grounded architecture baselines

  @B7_5_1 @browser_document
  Scenario: Open the Architecture Definition Document from analysis results
    Given I am on "/analyses/{analysisId}"
    When I follow "Open documentation"
    Then I should see "Architecture Definition Document"
    And I should see "Interface Catalog"
    When I open documentation section "Software Engineering Diagram"
    Then I should see "Software Engineering Diagram"
    When I open documentation section "UML Class Diagram"
    Then I should see "UML Class Diagram"

  @B7_5_2 @browser_pdf
  Scenario: Export Architecture Definition Document to PDF
    Given I am on "/analyses/{analysisId}/document"
    When I press "Export PDF"
    Then the "PDF" download should become available
    When I download the "PDF" document
    Then the downloaded "PDF" file should match the completed export

  @B7_5_3 @browser_markdown
  Scenario: Export Architecture Definition Document to Markdown
    Given I am on "/analyses/{analysisId}/document"
    When I press "Export Markdown"
    Then the "Markdown" download should become available
    When I download the "Markdown" document
    Then the downloaded "Markdown" file should match the completed export

  @B7_5_4 @browser_pdf
  Scenario: Retry a failed PDF export after transient failure
    Given I am on "/analyses/{analysisId}/document"
    And the next "PDF" export will fail
    When I press "Export PDF"
    Then the "PDF" export should fail with a retry action
    When the export failure is resolved
    And I press "Retry PDF export"
    Then the "PDF" download should become available
    When I download the "PDF" document
    Then the downloaded "PDF" file should match the completed export
