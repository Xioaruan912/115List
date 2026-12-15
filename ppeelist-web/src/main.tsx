import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { migrateLegacyWebStorage } from "./lib/storageCompat";
import "./styles/index.css";

migrateLegacyWebStorage();

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
