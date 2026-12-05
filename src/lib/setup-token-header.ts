// The header that carries SETUP_TOKEN on first-run bootstrap. Kept apart from
// setup-token.ts, which uses node:crypto, so the login screens can import it.
export const SETUP_TOKEN_HEADER = "x-converge-setup-token";
