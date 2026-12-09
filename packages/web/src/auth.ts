/** localStorage key of the API token; browser storage is per origin, so per uruk server port. */
export const TOKEN_KEY = "uruk_token";

export interface TokenStore {
	get(): string | null;
	set(token: string): void;
	clear(): void;
}

export const browserTokens: TokenStore = {
	get: () => localStorage.getItem(TOKEN_KEY),
	set: (token) => localStorage.setItem(TOKEN_KEY, token),
	clear: () => localStorage.removeItem(TOKEN_KEY),
};

/** The token from a `/login#token=<t>` fragment (never sent to the server). */
export function tokenFromHash(hash: string): string | null {
	const token = new URLSearchParams(hash.replace(/^#/, "")).get("token");
	return token?.trim() || null;
}
