import {
	MutationCache,
	QueryCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router";
import { ApiClient, ApiError, formatError, isAbort } from "./api/client.js";
import { ApiClientContext } from "./api/queries.js";
import { IdeaPage } from "./ideas/IdeaPage.js";
import { IdeasPage } from "./ideas/IdeasPage.js";
import { FeaturePage } from "./planning/FeaturePage.js";
import { RoadmapsPage } from "./planning/RoadmapsPage.js";
import { ProjectsPage } from "./projects/ProjectsPage.js";
import { QueuePage } from "./queue/QueuePage.js";
import { Layout } from "./shell/Layout.js";
import { StreamsPage } from "./streams/StreamsPage.js";
import { TicketPage } from "./ticket/TicketPage.js";
import { ToastContext, Toaster, type ToastStore } from "./toast.js";
import { HomeRedirect, ViewPage } from "./views/ViewPage.js";

export const routeTree = [
	{
		element: <Layout />,
		children: [
			{ index: true, element: <HomeRedirect /> },
			{ path: "v/:viewId", element: <ViewPage /> },
			{ path: "t/:ticketId", element: <TicketPage /> },
			{ path: "roadmaps", element: <RoadmapsPage /> },
			{ path: "features/:id", element: <FeaturePage /> },
			{ path: "ideas", element: <IdeasPage /> },
			{ path: "ideas/:id", element: <IdeaPage /> },
			{ path: "queue", element: <QueuePage /> },
			{ path: "queue/:name", element: <QueuePage /> },
			{ path: "projects", element: <ProjectsPage /> },
			{ path: "streams", element: <StreamsPage /> },
			{ path: "*", element: <Navigate to="/" replace /> },
		],
	},
];

/** Every failed query or mutation is toasted, except a caller's own abort. */
export function createQueryClient(store: ToastStore): QueryClient {
	const onError = (err: unknown) => {
		if (isAbort(err)) return;
		store.error(formatError(err));
	};
	return new QueryClient({
		queryCache: new QueryCache({ onError }),
		mutationCache: new MutationCache({ onError }),
		defaultOptions: {
			queries: {
				retry: (count, err) => !(err instanceof ApiError) && count < 2,
			},
		},
	});
}

/** Builds the app's singletons once, outside React rendering. */
export function createApp(store: ToastStore) {
	const router = createBrowserRouter(routeTree);
	const client = new ApiClient();
	const queryClient = createQueryClient(store);
	return { router, client, queryClient, store };
}

export function App({
	router,
	client,
	queryClient,
	store,
}: ReturnType<typeof createApp>) {
	return (
		<QueryClientProvider client={queryClient}>
			<ApiClientContext value={client}>
				<ToastContext value={store}>
					<RouterProvider router={router} />
					<Toaster store={store} />
				</ToastContext>
			</ApiClientContext>
		</QueryClientProvider>
	);
}
