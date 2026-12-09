import type { QueryError } from "./types.js";

/** One comma-separated value of a key term, unquoted, with its span. */
export interface TermValue {
	text: string;
	start: number;
	end: number;
}

/**
 * A whitespace-separated term with its span in the query string, as the
 * chip UI shows it. `key` is the key as typed (lowercased), or `null` for
 * free text; a leading `-` negates either kind. `error` is set for lexical problems (quotes, empty phrase).
 */
export interface QueryTerm {
	start: number;
	end: number;
	raw: string;
	negated: boolean;
	key: string | null;
	/** Span of the key name (without `-` and `:`); only for key terms. */
	keyStart: number;
	keyEnd: number;
	/** Key terms: the comma-separated values. Text terms: one value. */
	values: TermValue[];
	phrase: boolean;
	error: QueryError | null;
}

const KEY_PREFIX = /^(-?)([A-Za-z_]+):/;
const WHITESPACE = /\s/;
/** C0 controls that are not whitespace separators (tab, newline, CR, VT, FF). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point.
const CONTROL = /[\u0000-\u0008\u000e-\u001f]/;

/** Splits a query into terms. Quotes may group whitespace inside a term. */
export function termsOf(s: string): QueryTerm[] {
	const terms: QueryTerm[] = [];
	let i = 0;
	while (i < s.length) {
		if (WHITESPACE.test(s.charAt(i))) {
			i++;
			continue;
		}
		const start = i;
		let quoteAt = -1;
		while (i < s.length && (quoteAt >= 0 || !WHITESPACE.test(s.charAt(i)))) {
			if (s.charAt(i) === '"') quoteAt = quoteAt >= 0 ? -1 : i;
			i++;
		}
		const term = classify(s.slice(start, i), start);
		if (quoteAt >= 0) {
			term.error = { message: "unterminated quote", start: quoteAt, end: i };
		}
		const control = CONTROL.exec(term.raw);
		if (control && !term.error) {
			const at = start + control.index;
			const code = control[0].charCodeAt(0).toString(16).padStart(4, "0");
			term.error = {
				message: `control character U+${code.toUpperCase()} not allowed`,
				start: at,
				end: at + 1,
			};
		}
		terms.push(term);
	}
	return terms;
}

function classify(raw: string, start: number): QueryTerm {
	const end = start + raw.length;
	const m = KEY_PREFIX.exec(raw);
	if (m) {
		const [prefix, dash = "", name = ""] = m;
		const keyStart = start + dash.length;
		return {
			start,
			end,
			raw,
			negated: dash === "-",
			key: name.toLowerCase(),
			keyStart,
			keyEnd: keyStart + name.length,
			values: splitValues(raw.slice(prefix.length), start + prefix.length),
			phrase: false,
			error: null,
		};
	}
	// `--force` stays a positive word; only `-` + word/phrase negates.
	const negated = raw.startsWith("-") && !raw.startsWith("--");
	const body = negated ? raw.slice(1) : raw;
	const bodyStart = negated ? start + 1 : start;
	const term: QueryTerm = {
		start,
		end,
		raw,
		negated,
		key: null,
		keyStart: start,
		keyEnd: start,
		values: [{ text: body, start: bodyStart, end }],
		phrase: false,
		error: null,
	};
	if (/^-+$/.test(raw)) {
		term.error = {
			message: "- must be followed by a word or phrase to exclude",
			start,
			end,
		};
		return term;
	}
	if (!body.includes('"')) return term;
	const inner = body.slice(1, -1);
	if (
		body.length < 2 ||
		!body.startsWith('"') ||
		!body.endsWith('"') ||
		inner.includes('"')
	) {
		term.error = { message: "quote the whole phrase", start, end };
	} else if (inner.trim() === "") {
		term.error = { message: "empty phrase", start, end };
	}
	term.phrase = true;
	term.values = [{ text: inner, start: bodyStart, end }];
	return term;
}

/** Splits on commas outside quotes; quote characters are removed. */
function splitValues(text: string, offset: number): TermValue[] {
	const values: TermValue[] = [];
	let from = 0;
	let quoted = false;
	for (let i = 0; i <= text.length; i++) {
		const c = text.charAt(i);
		if (c === '"') quoted = !quoted;
		if (i === text.length || (c === "," && !quoted)) {
			values.push({
				text: text.slice(from, i).replaceAll('"', ""),
				start: offset + from,
				end: offset + i,
			});
			from = i + 1;
		}
	}
	return values;
}
