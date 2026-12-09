import ReactMarkdown, {
	type Components,
	defaultUrlTransform,
} from "react-markdown";

/** Whether `src` resolves to this page's origin (the CSP allows only those images). */
export function sameOrigin(src: string): boolean {
	try {
		return new URL(src, window.location.href).origin === window.location.origin;
	} catch {
		return false;
	}
}

const components: Components = {
	// The CSP (img-src 'self') blocks other origins' images: link them instead.
	img: ({ src, alt }) => {
		const url = typeof src === "string" ? src : "";
		if (url && sameOrigin(url)) return <img src={url} alt={alt ?? ""} />;
		if (!url) return <span>{alt}</span>;
		return (
			<a href={url} target="_blank" rel="noopener noreferrer">
				{alt || url}
			</a>
		);
	},
};

/**
 * Renders ticket markdown safely: react-markdown builds React elements (no
 * innerHTML), drops raw HTML (`skipHtml`; no rehype-raw), and its default URL
 * transform blanks `javascript:`/`data:` and other unsafe link targets.
 */
export function Markdown({ text }: { text: string }) {
	return (
		<div className="space-y-1 text-sm [&_h1]:font-bold [&_h2]:font-bold [&_h3]:font-semibold [&_pre]:overflow-x-auto [&_pre]:bg-base-200 [&_pre]:p-2 [&_a]:link [&_code]:font-mono [&_li]:ml-4 [&_ol]:list-decimal [&_ul]:list-disc">
			<ReactMarkdown
				skipHtml
				urlTransform={defaultUrlTransform}
				components={components}
			>
				{text}
			</ReactMarkdown>
		</div>
	);
}
