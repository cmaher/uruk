import type { Client } from "./client.js";
import type { OutputFormat } from "./output.js";
import type { Target } from "./remote.js";

/** What every command needs: the client, where it points, the output format and the cwd. */
export interface Ctx {
	client: Client;
	/** Local socket or remote server; resolved on first use (reads config). */
	target(): Target;
	/** Read at action time, after `--output` is parsed. */
	format(): OutputFormat;
	cwd: string;
}
