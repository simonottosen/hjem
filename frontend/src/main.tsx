import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// The headline serif, served from the page's own bundle: no request leaves
// for a font host.
import "@fontsource-variable/newsreader";
import "./index.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
