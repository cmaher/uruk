import { afterEach, describe, expect, it, vi } from "vitest";
import {
	browserShare,
	type Channel,
	type LiveMessage,
	type LiveSink,
	type Locks,
	type Share,
	shareStream,
} from "./share.js";
import type { LiveStatus } from "./useLiveUpdates.js";

/** Web Locks for one origin: exclusive, FIFO, released when the callback settles. */
class FakeLocks implements Locks {
	private held = new Set<string>();
	private waiting = new Map<string, (() => void)[]>();

	async request(
		name: string,
		options: { signal?: AbortSignal; ifAvailable?: boolean },
		callback: (lock: unknown) => Promise<void> | void,
	): Promise<unknown> {
		if (options.signal && options.ifAvailable) throw new Error("NotSupported");
		await Promise.resolve(); // grants are never synchronous
		if (this.held.has(name)) {
			if (options.ifAvailable) return callback(null);
			await this.wait(name, options.signal); // handed over, still held
		}
		this.held.add(name);
		try {
			return await callback({ name });
		} finally {
			const next = this.waiting.get(name)?.shift();
			if (next) next();
			else this.held.delete(name);
		}
	}

	private wait(name: string, signal?: AbortSignal): Promise<void> {
		return new Promise((resolve, reject) => {
			const queue = this.waiting.get(name) ?? [];
			this.waiting.set(name, queue);
			queue.push(resolve);
			signal?.addEventListener("abort", () => {
				const at = queue.indexOf(resolve);
				if (at < 0) return; // already granted
				queue.splice(at, 1);
				reject(signal.reason);
			});
		});
	}
}

/** BroadcastChannel for one origin: async, never to the sender, not after close. */
class FakeBus {
	private open = new Set<Channel>();
	channel(): Channel {
		const bus = this.open;
		const channel: Channel = {
			onmessage: null,
			postMessage(message: LiveMessage) {
				for (const other of bus) {
					if (other === channel) continue;
					queueMicrotask(() => other.onmessage?.({ data: message }));
				}
			},
			close() {
				bus.delete(channel);
			},
		};
		bus.add(channel);
		return channel;
	}
}

/** One running stream: the leader's runner the test drives. */
interface Run {
	sink: LiveSink;
	signal: AbortSignal;
}

let runs: Run[];
let share: Share;

interface Tab {
	data: string[];
	resyncs: number;
	status: LiveStatus;
	close(): void;
}

function openTab(useShare: Share | null = share): Tab {
	const controller = new AbortController();
	const tab: Tab = {
		data: [],
		resyncs: 0,
		status: "connecting",
		close: () => controller.abort(),
	};
	shareStream(
		(sink, signal) => runs.push({ sink, signal }),
		{
			data: (d) => tab.data.push(d),
			resync: () => tab.resyncs++,
			status: (s) => {
				tab.status = s;
			},
		},
		controller.signal,
		useShare,
	);
	return tab;
}

/** Lets every pending lock grant and broadcast land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function fresh() {
	runs = [];
	const locks = new FakeLocks();
	const bus = new FakeBus();
	share = { locks, channel: () => bus.channel() };
}

describe("shareStream", () => {
	it("the first tab runs the one stream; the others run none", async () => {
		fresh();
		const tabs = [openTab(), openTab(), openTab()];
		await settle();
		expect(runs).toHaveLength(1);
		expect(tabs).toHaveLength(3);
	});

	it("every tab, leader included, gets the leader's events and status", async () => {
		fresh();
		const tabs = [openTab(), openTab(), openTab()];
		await settle();
		runs[0]?.sink.status("open");
		runs[0]?.sink.data('{"kind":"ticket","ids":["ur-1"]}');
		runs[0]?.sink.resync();
		await settle();
		for (const tab of tabs) {
			expect(tab.status).toBe("open");
			expect(tab.data).toEqual(['{"kind":"ticket","ids":["ur-1"]}']);
			expect(tab.resyncs).toBe(1);
		}
	});

	it("a tab opened later learns the leader's status", async () => {
		fresh();
		openTab();
		await settle();
		runs[0]?.sink.status("open");
		const late = openTab();
		await settle();
		expect(late.status).toBe("open");
		expect(runs).toHaveLength(1);
	});

	it("when the leader closes, the next tab takes over and everyone resyncs", async () => {
		fresh();
		const [leader, a, b] = [openTab(), openTab(), openTab()];
		await settle();
		runs[0]?.sink.status("open");
		await settle();
		leader?.close();
		await settle();
		expect(runs[0]?.signal.aborted).toBe(true);
		expect(runs).toHaveLength(2);
		runs[1]?.sink.status("open");
		await settle();
		expect([a?.resyncs, b?.resyncs]).toEqual([1, 1]);
		runs[1]?.sink.data("x");
		await settle();
		expect([leader?.data, a?.data, b?.data]).toEqual([[], ["x"], ["x"]]);
		a?.close();
		await settle();
		expect(runs).toHaveLength(3);
	});

	it("a new leader whose first connect failed resyncs everyone once", async () => {
		fresh();
		const [leader, a, b] = [openTab(), openTab(), openTab()];
		await settle();
		leader?.close();
		await settle();
		// The runner's failed first attempt, then a reconnect (which resyncs).
		runs[1]?.sink.status("reconnecting");
		runs[1]?.sink.resync();
		runs[1]?.sink.status("open");
		await settle();
		expect([a?.resyncs, b?.resyncs]).toEqual([1, 1]);
	});

	it("a waiting tab that closes never leads", async () => {
		fresh();
		const leader = openTab();
		const waiter = openTab();
		await settle();
		waiter.close();
		await settle();
		leader.close();
		await settle();
		expect(runs).toHaveLength(1);
	});

	it("a tab closed before its lock is granted lets the next tab lead", async () => {
		fresh();
		openTab().close(); // React StrictMode mounts, unmounts, mounts
		const tab = openTab();
		await settle();
		expect(runs).toHaveLength(1);
		runs[0]?.sink.status("open");
		expect(tab.status).toBe("open");
	});

	it("without Web Locks or BroadcastChannel, each tab runs its own stream", async () => {
		fresh();
		const [a] = [openTab(null), openTab(null)];
		await settle();
		expect(runs).toHaveLength(2);
		runs[0]?.sink.data("x");
		expect(a?.data).toEqual(["x"]);
	});
});

describe("browserShare", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("is null when BroadcastChannel or navigator.locks is missing", () => {
		vi.stubGlobal("navigator", { locks: {} });
		expect(browserShare()).not.toBeNull();
		vi.stubGlobal("BroadcastChannel", undefined);
		expect(browserShare()).toBeNull();
		vi.unstubAllGlobals();
		vi.stubGlobal("navigator", {});
		expect(browserShare()).toBeNull();
	});
});
