import {
	MutationCache,
	QueryCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router";
import { ApiClient, ApiError, formatError, isAbort } from "./api/client.js";
import { ApiClientContext } from "./api/queries.js";
import { HomePage } from "./pages/HomePage.js";
import { LOGIN_HELP_PATH, LoginPage } from "./pages/LoginPage.js";
import { LoginHelpPage, ViewPage } from "./pages/Pages.js";
import { FeaturePage } from "./planning/FeaturePage.js";
import { RoadmapsPage } from "./planning/RoadmapsPage.js";
import { ProjectsPage } from "./projects/ProjectsPage.js";
import { Layout } from "./shell/Layout.js";
import { TicketPage } from "./ticket/TicketPage.js";
import { ToastContext, Toaster, type ToastStore } from "./toast.js";

export { LOGIN_HELP_PATH };

export const routeTree = [
	{ path: LOGIN_HELP_PATH, element: <LoginHelpPage /> },
	{ path: "/login", element: <LoginPage /> },
	{
		element: <Layout />,
		children: [
			// Home redirects to the first saved view once views exist.
			{ index: true, element: <HomePage /> },
			{ path: "v/:viewId", element: <ViewPage /> },
			{ path: "t/:ticketId", element: <TicketPage /> },
			{ path: "roadmaps", element: <RoadmapsPage /> },
			{ path: "features/:id", element: <FeaturePage /> },
			{ path: "projects", element: <ProjectsPage /> },
			{ path: "*", element: <Navigate to="/" replace /> },
		],
	},
];

/**
 * Every failed query or mutation is toasted; a 401 is not (the client already
 * redirected), nor is a caller's own abort.
 */
export function createQueryClient(store: ToastStore): QueryClient {
	const onError = (err: unknown) => {
		if (err instanceof ApiError && err.status === 401) return;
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

/** Minimal router surface the 401 handler needs (browser or memory router). */
interface Navigator {
	state: { location: { pathname: string } };
	navigate(to: string, options?: { replace?: boolean }): Promise<void>;
}

/** Sends the user to the login-help page on a 401 (once, not from that page itself). */
export function loginHelpRedirect(router: Navigator): () => void {
	return () => {
		if (router.state.location.pathname !== LOGIN_HELP_PATH) {
			void router.navigate(LOGIN_HELP_PATH, { replace: true });
		}
	};
}

/** Builds the app's singletons once, outside React rendering. */
export function createApp(store: ToastStore) {
	const router = createBrowserRouter(routeTree);
	const client = new ApiClient(loginHelpRedirect(router));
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
