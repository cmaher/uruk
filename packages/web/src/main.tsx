import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { App, createApp } from "./app.js";
import { toasts } from "./toast.js";
import "./index.css";

// The server's CSP has no 'unsafe-eval': stop zod probing `Function("")`,
// which would log a CSP violation on first parse.
z.config({ jitless: true });

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(
	<StrictMode>
		<App {...createApp(toasts)} />
	</StrictMode>,
);
