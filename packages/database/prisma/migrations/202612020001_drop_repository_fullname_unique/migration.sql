-- Allow renamed or recreated GitHub repositories (new githubRepositoryId) to reuse a fullName.
DROP INDEX IF EXISTS "Repository_fullName_key";
CREATE INDEX IF NOT EXISTS "Repository_fullName_idx" ON "Repository"("fullName");
