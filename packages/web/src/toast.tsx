import { createContext, useContext, useSyncExternalStore } from "react";

export interface Toast {
	id: number;
	text: string;
	at: number;
	kind: "error" | "info";
}

const DISMISS_MS = 8_000;
/** The same text again within this window is not shown twice. */
const DEDUPE_MS = 5_000;

/** Module-level store so the QueryClient's caches can toast outside React. */
export class ToastStore {
	private toasts: readonly Toast[] = [];
	private nextId = 1;
	private readonly listeners = new Set<() => void>();

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	readonly snapshot = (): readonly Toast[] => this.toasts;

	error(text: string): void {
		this.push(text, "error");
	}

	/** A confirmation (e.g. "created ur-5"). */
	info(text: string): void {
		this.push(text, "info");
	}

	private push(text: string, kind: Toast["kind"]): void {
		const now = Date.now();
		if (this.toasts.some((t) => t.text === text && now - t.at < DEDUPE_MS)) {
			return;
		}
		const id = this.nextId++;
		this.set([...this.toasts, { id, text, at: now, kind }]);
		setTimeout(() => this.dismiss(id), DISMISS_MS);
	}

	dismiss(id: number): void {
		this.set(this.toasts.filter((t) => t.id !== id));
	}

	private set(toasts: readonly Toast[]): void {
		this.toasts = toasts;
		for (const listener of this.listeners) listener();
	}
}

export const toasts = new ToastStore();

/** The app's store, for components that toast directly. */
export const ToastContext = createContext<ToastStore>(toasts);

export function useToasts(): ToastStore {
	return useContext(ToastContext);
}

export function Toaster({ store = toasts }: { store?: ToastStore }) {
	const list = useSyncExternalStore(store.subscribe, store.snapshot);
	if (list.length === 0) return null;
	return (
		<div className="toast toast-end z-50">
			{list.map((t) => (
				<div
					key={t.id}
					role="alert"
					className={`alert ${t.kind === "error" ? "alert-error" : "alert-success"}`}
				>
					<span className="font-mono text-sm">{t.text}</span>
					<button
						type="button"
						className="btn btn-ghost btn-xs"
						onClick={() => store.dismiss(t.id)}
					>
						✕
					</button>
				</div>
			))}
		</div>
	);
}
