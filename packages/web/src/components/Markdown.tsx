import ReactMarkdown, {
	type Components,
	defaultUrlTransform,
} from "react-markdown";
import remarkGfm from "remark-gfm";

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

const GFM = [remarkGfm];

/**
 * Renders ticket markdown safely: react-markdown builds React elements (no
 * innerHTML), drops raw HTML (`skipHtml`; no rehype-raw), and its default URL
 * transform blanks `javascript:`/`data:` and other unsafe link targets
 * (autolinked bare URLs too). GFM adds tables, task lists (read-only
 * checkboxes), strikethrough and autolinks.
 */
export function Markdown({ text }: { text: string }) {
	return (
		<div className="space-y-1 text-sm wrap-anywhere [&_h1]:font-bold [&_h2]:font-bold [&_h3]:font-semibold [&_pre]:overflow-x-auto [&_pre]:bg-base-200 [&_pre]:p-2 [&_a]:link [&_code]:font-mono [&_li]:ml-4 [&_ol]:list-decimal [&_ul]:list-disc [&_ul.contains-task-list]:list-none [&_table]:table [&_table]:table-xs [&_table]:w-auto">
			<ReactMarkdown
				skipHtml
				remarkPlugins={GFM}
				urlTransform={defaultUrlTransform}
				components={components}
			>
				{text}
			</ReactMarkdown>
		</div>
	);
}
