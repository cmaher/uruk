import { Link } from "react-router";

/** Links a feature or roadmap to the idea it was promoted from, if any. */
export function FromIdea({ id }: { id: string | null }) {
	if (!id) return null;
	return (
		<span className="text-xs">
			from idea{" "}
			<Link className="link font-mono" to={`/ideas/${id}`}>
				{id}
			</Link>
		</span>
	);
}
