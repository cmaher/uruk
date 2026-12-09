import { describe, expect, it } from "vitest";
import { SseParser } from "./sse.js";

function parse(chunks: string[]): string[] {
	const out: string[] = [];
	const parser = new SseParser((d) => out.push(d));
	for (const c of chunks) parser.feed(c);
	return out;
}

describe("SseParser", () => {
	it("dispatches data on a blank line, joining multi-line data", () => {
		expect(parse(["data: a\ndata: b\n\ndata:c\n\n"])).toEqual(["a\nb", "c"]);
	});

	it("handles any split point and LF, CRLF or CR line ends", () => {
		const text =
			'data: a\r\ndata: b\n\ndata: {"x":1}\r\n\r\ndata: two\r\rdata: three\n\n';
		const expected = ["a\nb", '{"x":1}', "two", "three"];
		for (let i = 0; i <= text.length; i++) {
			expect(parse([text.slice(0, i), text.slice(i)])).toEqual(expected);
		}
		expect(parse([...text])).toEqual(expected);
	});

	it("ignores comments, other fields and events without data", () => {
		expect(
			parse([
				": heartbeat\n\nevent: change\nid: 7\nretry: 10\n\ndata\n\nfoo: bar\ndata: x\n\n",
			]),
		).toEqual(["", "x"]);
	});

	it("holds an unterminated event until its blank line", () => {
		const out: string[] = [];
		const parser = new SseParser((d) => out.push(d));
		parser.feed("data: x\n");
		expect(out).toEqual([]);
		parser.feed("\n");
		expect(out).toEqual(["x"]);
	});
});
