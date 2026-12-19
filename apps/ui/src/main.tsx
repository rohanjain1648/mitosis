import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { configureGraft } from "./graft";
import { App } from "./App";
import "./theme.css";

configureGraft();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
