import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Home from "./app/page";
import "./app/globals.css";
import "./app/studio-workspace.css";
import "./app/workspace-pages.css";

const root = document.getElementById("root");
if (!root) throw new Error("幕谱页面容器不存在。");
createRoot(root).render(
  <StrictMode>
    <Home />
  </StrictMode>,
);
