import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";
import { browserTokens, type TokenStore, tokenFromHash } from "../auth.js";

export const LOGIN_HELP_PATH = "/login-help";

/**
 * `/login#token=<t>` (the link `uruk web` prints): stores the token for this
 * origin and replaces the history entry, so the token leaves the URL bar and
 * history, then goes home. Without a token, home if one is stored, else login help.
 */
export function LoginPage({ tokens = browserTokens }: { tokens?: TokenStore }) {
	const { hash } = useLocation();
	const navigate = useNavigate();
	useEffect(() => {
		const token = tokenFromHash(hash);
		if (token) tokens.set(token);
		void navigate(token || tokens.get() ? "/" : LOGIN_HELP_PATH, {
			replace: true,
		});
	}, [hash, navigate, tokens]);
	return <span className="loading loading-dots" />;
}
