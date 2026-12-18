import { type MouseEvent, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router";

/** Light or dark, as the current daisyUI theme declares it (`color-scheme`). */
export type Scheme = "light" | "dark";

function currentScheme(): Scheme {
	return getComputedStyle(document.documentElement).colorScheme === "dark"
		? "dark"
		: "light";
}

/** The page's color scheme, following `data-theme` changes on `<html>`. */
export function useScheme(): Scheme {
	const [scheme, setScheme] = useState(currentScheme);
	useEffect(() => {
		const observer = new MutationObserver(() => setScheme(currentScheme()));
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme"],
		});
		return () => observer.disconnect();
	}, []);
	return scheme;
}

const XLINK = "http://www.w3.org/1999/xlink";

/** The in-app path a click on the rendered graph lands on, if any. */
export function linkPath(target: EventTarget | null): string | null {
	if (!(target instanceof Element)) return null;
	const link = target.closest("a");
	const href =
		link?.getAttribute("href") ?? link?.getAttributeNS(XLINK, "href");
	return href?.startsWith("/") && !href.startsWith("//") ? href : null;
}

/**
 * A mermaid diagram. mermaid is imported on first render, so it lands in its
 * own chunk, and runs at its default `strict` security level (labels are
 * sanitised, no click callbacks). Clicks on its `href` links navigate inside
 * the SPA. A render failure is shown in place, so one bad graph never blanks
 * the page.
 */
export function Mermaid({ text, label }: { text: string; label: string }) {
	const ref = useRef<HTMLDivElement>(null);
	const id = `mermaid-${useId().replace(/[^A-Za-z0-9]/g, "")}`;
	const runs = useRef(0);
	const scheme = useScheme();
	const navigate = useNavigate();
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		// mermaid first removes any element with the render id: a fresh one per
		// run keeps the shown SVG until the new one replaces it.
		runs.current += 1;
		const renderId = `${id}-${runs.current}`;
		void (async () => {
			const { default: mermaid } = await import("mermaid");
			mermaid.initialize({
				startOnLoad: false,
				securityLevel: "strict",
				suppressErrorRendering: true,
				theme: scheme === "dark" ? "dark" : "default",
			});
			try {
				const { svg } = await mermaid.render(renderId, text);
				if (!live || !ref.current) return;
				// mermaid's strict mode has sanitised the SVG (DOMPurify).
				ref.current.innerHTML = svg;
				setError(null);
			} catch (err) {
				// Whatever mermaid left in <body> for this run.
				for (const stray of [renderId, `d${renderId}`]) {
					document.getElementById(stray)?.remove();
				}
				if (live) setError(err instanceof Error ? err.message : String(err));
			}
		})();
		return () => {
			live = false;
		};
	}, [id, text, scheme]);
	const onClick = (event: MouseEvent) => {
		// Modified and middle clicks keep the browser's own link handling.
		const plain =
			event.button === 0 &&
			!(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
		if (!plain) return;
		const path = linkPath(event.target);
		if (!path) return;
		event.preventDefault();
		void navigate(path);
	};
	return (
		<>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: delegates clicks on the SVG's own links */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: the SVG's links are focusable themselves */}
			<div
				ref={ref}
				role="img"
				aria-label={label}
				className="overflow-x-auto"
				onClick={onClick}
			/>
			{error && (
				<div role="alert" className="alert alert-error text-sm">
					<span>mermaid: {error}</span>
				</div>
			)}
		</>
	);
}
