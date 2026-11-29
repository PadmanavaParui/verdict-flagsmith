import type { Db } from "../db";
import type { FlagProposal, ProposalChanges, ProposalStatus } from "./schema";

type ProposalRow = {
  id: string;
  status: string;
  changes_json: string;
  reason: string;
  cited_seqs: string;
  created_at: string;
  resolved_at: string | null;
  applied_at: string | null;
  error: string | null;
};

function rowToProposal(row: ProposalRow): FlagProposal {
  return {
    id: row.id,
    status: row.status as ProposalStatus,
    changes: JSON.parse(row.changes_json) as ProposalChanges,
    reason: row.reason,
    cited_seqs: JSON.parse(row.cited_seqs) as number[],
    created_at: row.created_at,
    resolved_at: row.resolved_at,
    applied_at: row.applied_at,
    error: row.error,
  };
}

export function insertProposal(db: Db, p: FlagProposal): void {
  db.prepare(`
    INSERT INTO flag_proposals (id, status, changes_json, reason, cited_seqs, created_at, resolved_at, applied_at, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    p.id,
    p.status,
    JSON.stringify(p.changes),
    p.reason,
    JSON.stringify(p.cited_seqs),
    p.created_at,
    p.resolved_at ?? null,
    p.applied_at ?? null,
    p.error ?? null,
  );
}

export function getProposal(db: Db, id: string): FlagProposal | null {
  const row = db.prepare("SELECT * FROM flag_proposals WHERE id = ?").get(id) as ProposalRow | undefined;
  return row ? rowToProposal(row) : null;
}

export function listProposals(db: Db, status?: ProposalStatus): FlagProposal[] {
  if (status) {
    const rows = db.prepare("SELECT * FROM flag_proposals WHERE status = ? ORDER BY created_at DESC").all(status) as ProposalRow[];
    return rows.map(rowToProposal);
  }
  const rows = db.prepare("SELECT * FROM flag_proposals ORDER BY created_at DESC").all() as ProposalRow[];
  return rows.map(rowToProposal);
}

export function updateProposalStatus(
  db: Db,
  id: string,
  status: ProposalStatus,
  meta: { resolved_at?: string; applied_at?: string; error?: string } = {},
): void {
  db.prepare(`
    UPDATE flag_proposals
    SET status = ?,
        resolved_at = COALESCE(?, resolved_at),
        applied_at = COALESCE(?, applied_at),
        error = ?
    WHERE id = ?
  `).run(
    status,
    meta.resolved_at ?? null,
    meta.applied_at ?? null,
    meta.error ?? null,
    id,
  );
}
