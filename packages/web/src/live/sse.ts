/**
 * Incremental `text/event-stream` parser (the WHATWG rules uruk needs):
 * lines end in LF, CRLF or CR; `data:` lines accumulate (one leading space
 * dropped) and a blank line dispatches them; `:` comments (heartbeats; an empty
 * field name) and other fields are ignored. Chunks may split anywhere, even mid-line.
 */
export class SseParser {
	private buffer = "";
	private data: string[] = [];
	/** A CR ended the last chunk; a leading LF in the next one belongs to it. */
	private pendingCr = false;

	constructor(private readonly onData: (data: string) => void) {}

	feed(chunk: string): void {
		let text = chunk;
		if (this.pendingCr && text.startsWith("\n")) text = text.slice(1);
		this.pendingCr = text.endsWith("\r");
		this.buffer += text;
		const lines = this.buffer.split(/\r\n|\r|\n/);
		this.buffer = lines.pop() ?? "";
		for (const line of lines) this.line(line);
	}

	private line(line: string): void {
		if (line === "") {
			if (this.data.length > 0) this.onData(this.data.join("\n"));
			this.data = [];
			return;
		}
		const colon = line.indexOf(":");
		const field = colon < 0 ? line : line.slice(0, colon);
		if (field !== "data") return;
		const value = colon < 0 ? "" : line.slice(colon + 1);
		this.data.push(value.startsWith(" ") ? value.slice(1) : value);
	}
}
