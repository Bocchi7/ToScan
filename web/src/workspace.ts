import type { AnswerResponse, Citation } from '../../src/contracts.ts';
import { readImport } from '../../src/link-import.ts';

export interface Draft { rows: string[]; question: string }
export interface Turn { input: Draft; answer: AnswerResponse }
export interface EvidenceSelection { turn: number; documentId: string; citation?: Citation }
export interface Workspace {
  draft: Draft;
  turns: Turn[];
  evidence: EvidenceSelection | null;
  expired?: boolean;
}

const storageKey = 'toscan.workspace.v1';
export const emptyDraft = (): Draft => ({ rows: [''], question: '' });
export const emptyWorkspace = (): Workspace => ({ draft: emptyDraft(), turns: [], evidence: null });

function validDraft(value: Draft | undefined) {
  return value && typeof value.question === 'string' && Array.isArray(value.rows) &&
    value.rows.every((row) => typeof row === 'string');
}

export function loadWorkspace(key = storageKey) {
  let workspace = emptyWorkspace();
  let storageFailed = false;
  try {
    const saved: Workspace | null = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (saved && validDraft(saved.draft) && Array.isArray(saved.turns) && saved.turns.every(
      ({ input, answer }) => validDraft(input) && typeof answer?.analysisId === 'string' &&
        Array.isArray(answer.sources) && Array.isArray(answer.findings) &&
        Array.isArray(answer.gaps) && Array.isArray(answer.citations),
    )) workspace = saved;
  } catch {
    storageFailed = true;
  }

  const imported = readImport(window.location.hash);
  if (imported?.urls.length) {
    workspace = { ...workspace, draft: { ...workspace.draft, rows: [
      ...workspace.draft.rows.filter((row) => row.trim()), ...imported.urls,
    ] } };
  }
  return { workspace, imported, storageFailed };
}

export function saveWorkspace(workspace: Workspace, key = storageKey) {
  if (!workspace.turns.length && !workspace.draft.question && workspace.draft.rows.every((row) => !row.trim())) {
    sessionStorage.removeItem(key);
  } else {
    sessionStorage.setItem(key, JSON.stringify(workspace));
  }
}

export function selectCitation(turn: number, citation: Citation): EvidenceSelection {
  return { turn, documentId: citation.documentId, citation };
}
