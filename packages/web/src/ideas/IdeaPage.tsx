import { useApiQuery } from "../api/queries.js";
import { Loaded, useParam } from "../components/Loaded.js";
import { useItemPage } from "../planning/project.js";
import { IdeaCard } from "./IdeaCard.js";

/** `/ideas/:id`: one idea with its whole notes; a retired ID is replaced by the current one. */
export function IdeaPage() {
	const ref = useParam("id");
	const idea = useApiQuery("getIdea", { params: { ref } });
	const key = useItemPage("getIdea", "/ideas", ref, idea.data);
	return (
		<Loaded query={idea} keep>
			{(i) => (
				<article className="max-w-4xl">
					<IdeaCard key={key} idea={i} full />
				</article>
			)}
		</Loaded>
	);
}
