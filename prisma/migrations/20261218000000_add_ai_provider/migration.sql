-- Records which LLMProvider produced each summary and assistant chat reply, since the model name alone doesn't say
-- (an OpenRouter-style "vendor/model:free" id can come from openrouter or aperture). Existing rows stay NULL: their
-- provider can't be recovered reliably.
ALTER TABLE "AiSummary" ADD COLUMN "provider" TEXT;
ALTER TABLE "AiChatMessage" ADD COLUMN "provider" TEXT;
