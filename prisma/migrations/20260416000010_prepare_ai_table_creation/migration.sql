-- Only the fresh bootstrap uses empty AI placeholders. Preserve existing
-- installations' tables and leave their applied migration files intact.
DO $migration$
BEGIN
    IF to_regclass('"_converge_bootstrap"') IS NOT NULL THEN
        DROP TABLE "AiSummary", "AiChatMessage";
    END IF;
END;
$migration$;
