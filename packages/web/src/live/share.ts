import type { LiveStatus } from "./useLiveUpdates.js";

/** Where one live stream delivers: change data, a full resync, and status. */
export interface LiveSink {
	data(data: string): void;
	resync(): void;
	status(status: LiveStatus): void;
}

/** Runs the event stream into `sink` until `signal` aborts. */
export type StreamRunner = (sink: LiveSink, signal: AbortSignal) => void;

/** The slice of `BroadcastChannel` this uses. */
export interface Channel {
	postMessage(message: LiveMessage): void;
	onmessage: ((event: { data: LiveMessage }) => void) | null;
	close(): void;
}

/** The slice of `navigator.locks` this uses. */
export interface Locks {
	request(
		name: string,
		options: { signal?: AbortSignal; ifAvailable?: boolean },
		callback: (lock: unknown) => Promise<void> | void,
	): Promise<unknown>;
}

/** What tabs share the stream through; `null` means one stream per tab. */
export interface Share {
	locks: Locks;
	channel(name: string): Channel;
}

export type LiveMessage =
	| { type: "data"; data: string }
	| { type: "resync" }
	| { type: "status"; status: LiveStatus }
	/** A new tab asks the leader for its status. */
	| { type: "hello" };

export const LIVE_NAME = "uruk-live";

/** The browser's Web Locks and BroadcastChannel, or `null` if either is missing. */
export function browserShare(): Share | null {
	if (typeof navigator === "undefined" || !navigator.locks) return null;
	if (typeof BroadcastChannel === "undefined") return null;
	return {
		locks: navigator.locks as Locks,
		channel: (name) => new BroadcastChannel(name) as unknown as Channel,
	};
}

/**
 * Runs one stream for every tab of the origin: the holder of the `uruk-live`
 * Web Lock runs it and rebroadcasts what it delivers; the other tabs apply
 * the broadcasts. When the leader tab closes its lock is released and the
 * next waiting tab takes over, resyncing everyone since events may have been
 * missed in between. Without `share`, this tab runs its own stream.
 */
export function shareStream(
	run: StreamRunner,
	sink: LiveSink,
	signal: AbortSignal,
	share: Share | null,
): void {
	if (!share) {
		run(sink, signal);
		return;
	}
	const channel = share.channel(LIVE_NAME);
	let leader = false;
	let status: LiveStatus = "connecting";
	const apply = (m: LiveMessage) => {
		if (m.type === "data") sink.data(m.data);
		else if (m.type === "resync") sink.resync();
		else if (m.type === "status") sink.status(m.status);
	};
	const send = (m: LiveMessage) => {
		apply(m);
		channel.postMessage(m);
	};
	channel.onmessage = ({ data }) => {
		if (data.type !== "hello") apply(data);
		else if (leader) channel.postMessage({ type: "status", status });
	};

	const lead = (takeover: boolean) => {
		if (signal.aborted) return;
		leader = true;
		const broadcast: LiveSink = {
			data: (data) => send({ type: "data", data }),
			resync: () => {
				takeover = false; // a reconnect's resync covers the takeover
				send({ type: "resync" });
			},
			status: (next) => {
				status = next;
				send({ type: "status", status: next });
				if (next === "open" && takeover) {
					takeover = false;
					send({ type: "resync" });
				}
			},
		};
		run(broadcast, signal);
		// Hold the lock until this tab stops.
		return new Promise<void>((resolve) =>
			signal.addEventListener("abort", () => resolve(), { once: true }),
		);
	};
	const ignoreAbort = (err: unknown) => {
		if (!signal.aborted) throw err;
	};
	// First try without waiting: a tab that has to wait takes over from a leader.
	// (Web Locks refuse `signal` together with `ifAvailable`.)
	share.locks
		.request(LIVE_NAME, { ifAvailable: true }, (lock) => {
			if (lock) return lead(false);
			channel.postMessage({ type: "hello" });
			return void share.locks
				.request(LIVE_NAME, { signal }, () => lead(true))
				.catch(ignoreAbort);
		})
		.catch(ignoreAbort);
	signal.addEventListener("abort", () => channel.close(), { once: true });
}
