import { api } from '../../api';
import type { TwinInfo, TwinSpec } from '../../types';

/** Model files whose preview was already sent in this session (one upload per model, whichever view renders first). */
const sent = new Set<string>();

/**
 * The onSnapshot handler for a twin view: defined only when the twin has a 3D model without a stored preview and the
 * user may save one (admin). The preview replaces the full 3D model on fleet cards.
 */
export function snapshotSaver(machineId: number | undefined, spec: TwinSpec | null | undefined, allowed: boolean, onSaved?: (t: TwinInfo) => void) {
  const model = spec?.model;
  if (!allowed || !machineId || !model || model.thumb) return undefined;
  const key = `${machineId}:${model.file}`;
  if (sent.has(key)) return undefined;
  return (dataUrl: string) => {
    if (sent.has(key)) return;
    sent.add(key);
    api
      .saveTwinThumbnail(machineId, dataUrl)
      .then((t) => onSaved?.(t))
      .catch((err) => {
        sent.delete(key);
        console.warn('[twin] preview not saved', err);
      });
  };
}
