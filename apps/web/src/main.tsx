import { MtoneProvider } from "@bixlab/mtone";
import "@bixlab/mtone/styles.css";
import { createRoot } from "react-dom/client";

createRoot(document.getElementById("root")!).render(
  <MtoneProvider>
    <main>
      <h1>LabTrack</h1>
    </main>
  </MtoneProvider>,
);
