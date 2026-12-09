import ReactMarkdown, { defaultUrlTransform } from "react-markdown";

/**
 * Renders ticket markdown safely: react-markdown builds React elements (no
 * innerHTML), drops raw HTML (`skipHtml`; no rehype-raw), and its default URL
 * transform blanks `javascript:`/`data:` and other unsafe link targets.
 */
export function Markdown({ text }: { text: string }) {
	return (
		<div className="space-y-1 text-sm [&_h1]:font-bold [&_h2]:font-bold [&_h3]:font-semibold [&_pre]:overflow-x-auto [&_pre]:bg-base-200 [&_pre]:p-2 [&_a]:link [&_code]:font-mono [&_li]:ml-4 [&_ol]:list-decimal [&_ul]:list-disc">
			<ReactMarkdown skipHtml urlTransform={defaultUrlTransform}>
				{text}
			</ReactMarkdown>
		</div>
	);
}
