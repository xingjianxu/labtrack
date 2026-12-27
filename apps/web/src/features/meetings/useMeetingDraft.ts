import { useCallback, useRef, useState } from "react";
import type { BlockEditorBlock } from "@bixlab/mtone-blockeditor";

type Draft = { blocks: BlockEditorBlock[]; version: number; loadedVersion: number };

export function useMeetingDraft(serverVersion: number | undefined) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const latest = useRef<Draft | null>(null);
  const inFlight = useRef(false);

  const update = useCallback((next: Draft | null) => {
    latest.current = next;
    setDraft(next);
  }, []);
  const discard = useCallback(() => update(null), [update]);

  function change(blocks: BlockEditorBlock[]) {
    if (serverVersion === undefined) return;
    const previous = latest.current;
    update({
      blocks,
      version: previous?.version ?? serverVersion,
      loadedVersion: previous?.loadedVersion ?? serverVersion,
    });
  }

  function accept(version: number) {
    if (latest.current) update({ ...latest.current, version });
  }

  function saved(submitted: Draft, version: number) {
    if (latest.current === submitted) update(null);
    else accept(version);
    return latest.current !== null;
  }

  return {
    draft, latest, inFlight, change, accept, saved, discard,
    loadedVersion: draft?.loadedVersion ?? serverVersion,
    conflict: draft !== null && serverVersion !== undefined && serverVersion > draft.version,
  };
}
