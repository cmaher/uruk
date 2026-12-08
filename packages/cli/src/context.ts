import type { Client } from "./client.js";
import type { OutputFormat } from "./output.js";

/** What every command needs: the socket client, the output format and the cwd. */
export interface Ctx {
	client: Client;
	/** Read at action time, after `--output` is parsed. */
	format(): OutputFormat;
	cwd: string;
}
