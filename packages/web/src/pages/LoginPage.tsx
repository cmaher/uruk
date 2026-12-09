import { routes } from "@uruk/contract";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";
import type { ApiClient } from "../api/client.js";
import { useApiClient } from "../api/queries.js";
import { browserTokens, type TokenStore, tokenFromHash } from "../auth.js";

export const LOGIN_HELP_PATH = "/login-help";

/** Whether `health` accepts the token (or, with none given, the stored one). */
async function works(client: ApiClient, token?: string): Promise<boolean> {
	try {
		await client.call(routes.health, {}, token === undefined ? {} : { token });
		return true;
	} catch {
		return false;
	}
}

/**
 * `/login#token=<t>` (the link `uruk web` prints). The token leaves the URL
 * at once (history entry replaced; the browser's global history still has
 * the link until `uruk token rotate`). It replaces the stored token only
 * after `health` accepts it; otherwise a still-working old token is kept.
 * Without a token in the link: home if one is stored, else login help.
 */
export function LoginPage({ tokens = browserTokens }: { tokens?: TokenStore }) {
	const { hash } = useLocation();
	const navigate = useNavigate();
	const client = useApiClient();
	const started = useRef(false);
	useEffect(() => {
		if (started.current) return;
		started.current = true;
		const token = tokenFromHash(hash);
		const go = (to: string) => void navigate(to, { replace: true });
		if (!token) {
			go(tokens.get() ? "/" : LOGIN_HELP_PATH);
			return;
		}
		go("/login");
		void (async () => {
			if (await works(client, token)) {
				tokens.set(token);
				go("/");
			} else if (tokens.get() && (await works(client))) {
				go("/");
			} else {
				go(LOGIN_HELP_PATH);
			}
		})();
	}, [hash, navigate, tokens, client]);
	return <span className="loading loading-dots" />;
}
