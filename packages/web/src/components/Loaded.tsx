import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useParams } from "react-router";

/** Loading spinner, nothing on error (the error is toasted), else the content. */
export function Loaded<T>({
	query,
	children,
}: {
	query: UseQueryResult<T>;
	children: (data: T) => ReactNode;
}) {
	if (query.isPending) return <span className="loading loading-dots" />;
	if (query.isError) return null;
	return <>{children(query.data)}</>;
}

export function useParam(name: string): string {
	const value = useParams()[name];
	if (value === undefined) throw new Error(`route has no :${name}`);
	return value;
}
