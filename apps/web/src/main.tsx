import { MtoneProvider, ToastProvider } from "@bixlab/mtone";
import "@bixlab/mtone/reset.css";
import "@bixlab/mtone/styles.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { SessionProvider } from "./features/auth/session";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <MtoneProvider locale="zh">
    <ToastProvider>
      <SessionProvider>
        <App />
      </SessionProvider>
    </ToastProvider>
  </MtoneProvider>,
);
