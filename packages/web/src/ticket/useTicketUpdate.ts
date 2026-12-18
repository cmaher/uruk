import { useQueryClient } from "@tanstack/react-query";
import type { TicketDetail, UpdateTicketRequest } from "@uruk/contract";
import { apiKey, settled, useApiMutation } from "../api/queries.js";

/** The detail cache key; always the canonical ID (TicketPage redirects aliases). */
export function ticketKey(id: string) {
	return apiKey("getTicket", { params: { ref: id } });
}

/**
 * Optimistic field edit: the cached detail shows the change at once and is
 * rolled back if the server refuses (the MutationCache toasts why).
 */
export function useTicketUpdate(id: string) {
	const queryClient = useQueryClient();
	const key = ticketKey(id);
	const mutation = useApiMutation("updateTicket", {
		onMutate: async (input) => {
			await queryClient.cancelQueries({ queryKey: key });
			const previous = queryClient.getQueryData<TicketDetail>(key);
			if (previous && input.body) {
				const { force: _force, ...fields } = input.body;
				queryClient.setQueryData(key, { ...previous, ...fields });
			}
			return { previous };
		},
		onError: (_err, _input, context) => {
			if (context?.previous) queryClient.setQueryData(key, context.previous);
		},
	});
	return (body: UpdateTicketRequest) =>
		settled(mutation.mutateAsync({ params: { ref: id }, body }));
}
