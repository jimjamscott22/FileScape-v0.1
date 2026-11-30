import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main>
      <h1>FileScape</h1>
      <p>Local filesystem explorer</p>
      <p role="status">Folder scanning will be available in Phase 1.</p>
    </main>
  </StrictMode>,
);
