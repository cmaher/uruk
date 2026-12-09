import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, createApp } from "./app.js";
import { toasts } from "./toast.js";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(
	<StrictMode>
		<App {...createApp(toasts)} />
	</StrictMode>,
);
