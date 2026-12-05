-- CON-59: a user is identified by the Redmine server they signed in with and their id there, not by login, which two
-- servers can share. Existing users start unbound; the connect flow binds one only when its stored API key, sent to its
-- stored server, answers with the same user id (src/lib/redmine-connect.ts), never on a matching login alone.
ALTER TABLE "User" ADD COLUMN "redmineBaseUrl" TEXT;
ALTER TABLE "User" ADD COLUMN "redmineUserId" INTEGER;

DROP INDEX "User_emailOrUsername_key";
CREATE INDEX "User_emailOrUsername_idx" ON "User"("emailOrUsername");

-- Postgres treats NULLs as distinct, so any number of unbound users fit under this key.
CREATE UNIQUE INDEX "User_redmineBaseUrl_redmineUserId_key" ON "User"("redmineBaseUrl", "redmineUserId");
