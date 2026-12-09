import { useState } from "react";
import { QueryBar } from "../query/QueryBar.js";

const DEFAULT_QUERY = "status:open,in_progress";

/**
 * Home: the query bar and the canonical query it produces. The ticket table
 * that runs the query (and the redirect to the first saved view) lands with
 * uruk-46/uruk-45.
 */
export function HomePage() {
	const [query, setQuery] = useState(DEFAULT_QUERY);
	return (
		<section className="max-w-4xl space-y-2">
			<QueryBar value={query} onChange={setQuery} />
			<p className="text-xs opacity-70">
				Canonical query: <code data-testid="canonical">{query}</code>
			</p>
		</section>
	);
}
