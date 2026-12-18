/**
 * Instants as nanoseconds since the Unix epoch, printed the way chrono's `to_rfc3339` prints a
 * UTC time (ur wrote them into reports and `state.json`): no fraction when whole seconds, else
 * 3, 6 or 9 digits, and a `+00:00` offset.
 */
export type Instant = bigint;

const NS_PER_SEC = 1_000_000_000n;
const RFC3339_RE =
	/^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;

export function formatInstant(t: Instant): string {
	let secs = t / NS_PER_SEC;
	let nanos = t % NS_PER_SEC;
	if (nanos < 0n) {
		nanos += NS_PER_SEC;
		secs -= 1n;
	}
	const base = new Date(Number(secs) * 1000).toISOString().slice(0, 19);
	let frac = "";
	if (nanos !== 0n) {
		const digits = String(nanos).padStart(9, "0");
		frac = `.${nanos % 1_000_000n === 0n ? digits.slice(0, 3) : nanos % 1000n === 0n ? digits.slice(0, 6) : digits}`;
	}
	return `${base}${frac}+00:00`;
}

/** An RFC 3339 timestamp, or `null` when `text` is not one. */
export function parseInstant(text: string): Instant | null {
	const m = RFC3339_RE.exec(text);
	if (!m) return null;
	const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as number[];
	const ms = Date.UTC(y as number, (mo as number) - 1, d, h, mi, s);
	const check = new Date(ms);
	if (check.getUTCDate() !== d || check.getUTCMonth() !== (mo as number) - 1)
		return null;
	if ((h as number) > 23 || (mi as number) > 59 || (s as number) > 60)
		return null;
	const frac = BigInt((m[7] ?? "").slice(0, 9).padEnd(9, "0"));
	const offsetMin =
		m[8] !== undefined
			? 0
			: (m[9] === "-" ? -1 : 1) * (Number(m[10]) * 60 + Number(m[11]));
	return (BigInt(ms) / 1000n - BigInt(offsetMin * 60)) * NS_PER_SEC + frac;
}
