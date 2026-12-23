import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useParams } from "react-router";

/**
 * Loading spinner, nothing on error (the error is toasted), else the content.
 * With `keep`, a failed refetch leaves the content up, and with it any
 * unsaved draft inside.
 */
export function Loaded<T>({
	query,
	keep = false,
	children,
}: {
	query: UseQueryResult<T>;
	keep?: boolean;
	children: (data: T) => ReactNode;
}) {
	if (query.isPending) return <span className="loading loading-dots" />;
	if (query.data === undefined || (query.isError && !keep)) return null;
	return <>{children(query.data)}</>;
}

export function useParam(name: string): string {
	const value = useParams()[name];
	if (value === undefined) throw new Error(`route has no :${name}`);
	return value;
}
