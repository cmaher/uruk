import {
	type InfiniteData,
	type Query,
	type QueryClient,
	useQueryClient,
} from "@tanstack/react-query";
import type { Ticket, UpdateTicketRequest } from "@uruk/contract";
import { useApiMutation } from "../api/queries.js";

/** One `queryTickets` response. */
export interface TicketPage {
	tickets: Ticket[];
	total: number;
}

type Cached = TicketPage | InfiniteData<TicketPage, number>;

const isTicketQuery = (q: Query) => q.queryKey[0] === "queryTickets";

function patchPage(page: TicketPage, id: string, fields: Partial<Ticket>) {
	return {
		...page,
		tickets: page.tickets.map((t) => (t.id === id ? { ...t, ...fields } : t)),
	};
}

/** Shows an edit in every cached ticket query (table pages and expanded children). */
function patchTicket(
	queryClient: QueryClient,
	id: string,
	fields: Partial<Ticket>,
): void {
	queryClient.setQueriesData<Cached>({ predicate: isTicketQuery }, (data) => {
		if (!data) return data;
		if ("pages" in data) {
			return {
				...data,
				pages: data.pages.map((p) => patchPage(p, id, fields)),
			};
		}
		return patchPage(data, id, fields);
	});
}

/**
 * Inline status/priority/type edit from a table row: every cached ticket
 * query shows it at once and is restored if the server refuses (the
 * MutationCache toasts why); success refetches like any ticket change.
 */
export function useInlineEdit() {
	const queryClient = useQueryClient();
	const mutation = useApiMutation("updateTicket", {
		onMutate: async (input) => {
			await queryClient.cancelQueries({ predicate: isTicketQuery });
			const previous = queryClient.getQueriesData<Cached>({
				predicate: isTicketQuery,
			});
			const id = input.params?.ref;
			if (id && input.body) {
				const { type, ...rest } = input.body;
				const fields: Partial<Ticket> = { ...rest } as Partial<Ticket>;
				if (type) fields.type = type as Ticket["type"];
				patchTicket(queryClient, id, fields);
			}
			return { previous };
		},
		onError: (_err, _input, context) => {
			for (const [key, data] of context?.previous ?? []) {
				queryClient.setQueryData(key, data);
			}
		},
	});
	return (id: string, body: UpdateTicketRequest) =>
		mutation.mutate({ params: { ref: id }, body });
}
