"use client";

import { Check, Flag, RefreshCw, Sparkles, X, AlertCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { FlagProposal } from "@/advisor/schema";
import type { GateFlags } from "@/flags";

type ProposalData = {
  flags: GateFlags;
  pending: FlagProposal[];
  resolved: FlagProposal[];
};

type Notice = { tone: "ok" | "bad" | "warn"; text: string } | null;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message ?? `Request failed (${res.status}).`);
  return json as T;
}

export default function FlagsPage() {
  const [data, setData] = useState<ProposalData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);

  const load = useCallback(async () => {
    try {
      const res = await getJson<ProposalData>("/api/flags/proposals");
      setData(res);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load flag proposals.");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    getJson<ProposalData>("/api/flags/proposals")
      .then((res) => {
        if (cancelled) return;
        setData(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : "Could not load flag proposals.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleApprove = async (id: string) => {
    setBusy(`approve-${id}`);
    setNotice(null);
    try {
      await getJson(`/api/flags/proposals/${id}/approve`, { method: "POST" });
      setNotice({ tone: "ok", text: `Proposal ${id} approved and applied to Flagsmith.` });
      await load();
    } catch (err) {
      setNotice({ tone: "bad", text: err instanceof Error ? err.message : "Approval failed." });
    } finally {
      setBusy(null);
    }
  };

  const handleReject = async (id: string) => {
    setBusy(`reject-${id}`);
    setNotice(null);
    try {
      await getJson(`/api/flags/proposals/${id}/reject`, { method: "POST" });
      setNotice({ tone: "warn", text: `Proposal ${id} rejected.` });
      await load();
    } catch (err) {
      setNotice({ tone: "bad", text: err instanceof Error ? err.message : "Rejection failed." });
    } finally {
      setBusy(null);
    }
  };

  const handleAnalyzeViolation = async () => {
    setBusy("analyze");
    setNotice(null);
    try {
      const res = await getJson<{ proposal: FlagProposal }>("/api/flags/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      setNotice({
        tone: "ok",
        text: `Flag Advisor generated proposal ${res.proposal.id} citing ledger seq #${res.proposal.cited_seqs.join(", #")}.`,
      });
      await load();
    } catch (err) {
      setNotice({ tone: "bad", text: err instanceof Error ? err.message : "Failed to generate proposal." });
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="mx-auto max-w-5xl p-6 sm:p-10">
      <header className="mb-8 border-b border-line pb-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
              <Flag size={14} className="text-accent" />
              Flagsmith Controls
            </div>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">Flag Advisor</h1>
            <p className="mt-1 text-sm text-secondary">
              AI agent monitors ledger violations and proposes feature flag adjustments. Human operator must approve
              before changes take effect in Flagsmith.
            </p>
          </div>
          <button
            onClick={handleAnalyzeViolation}
            disabled={busy !== null}
            className="flex items-center gap-2 rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background transition hover:bg-foreground/90 disabled:opacity-50"
          >
            <Sparkles size={16} />
            {busy === "analyze" ? "Analyzing..." : "Analyze Violation"}
          </button>
        </div>
      </header>

      {notice && (
        <div
          className={`mb-6 flex items-center justify-between rounded-lg border p-4 text-sm ${
            notice.tone === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
              : notice.tone === "bad"
                ? "border-rose-500/30 bg-rose-500/10 text-rose-400"
                : "border-amber-500/30 bg-amber-500/10 text-amber-400"
          }`}
        >
          <span>{notice.text}</span>
          <button onClick={() => setNotice(null)} className="text-xs opacity-75 hover:opacity-100">
            Dismiss
          </button>
        </div>
      )}

      {loadError && (
        <div className="mb-6 flex items-center gap-2 rounded-lg border border-bad/30 bg-bad/10 p-4 text-sm text-bad">
          <AlertCircle size={16} />
          <span>{loadError}</span>
        </div>
      )}

      {/* Active Flags Cards */}
      <section className="mb-10">
        <h2 className="mb-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">Active Feature Flags</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-line bg-surface p-4">
            <span className="text-xs text-muted-foreground">gate_mode</span>
            <div className="mt-2 flex items-center gap-2">
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  data?.flags.gate_mode === "enforce" ? "bg-emerald-400" : "bg-amber-400"
                }`}
              />
              <span className="font-mono text-base font-semibold uppercase text-foreground">
                {data?.flags.gate_mode ?? "..."}
              </span>
            </div>
            <p className="mt-2 text-xs text-secondary">
              {data?.flags.gate_mode === "enforce"
                ? "Gate blocks non-compliant transactions."
                : "Gate observes transactions and logs violations."}
            </p>
          </div>

          <div className="rounded-xl border border-line bg-surface p-4">
            <span className="text-xs text-muted-foreground">max_spend_per_purchase</span>
            <div className="mt-2 font-mono text-base font-semibold text-foreground">
              {data?.flags ? `$${(data.flags.max_spend_per_purchase / 100).toFixed(2)}` : "..."}
            </div>
            <p className="mt-2 text-xs text-secondary">
              {data?.flags ? `${data.flags.max_spend_per_purchase} cents limit per purchase.` : "..."}
            </p>
          </div>

          <div className="rounded-xl border border-line bg-surface p-4">
            <span className="text-xs text-muted-foreground">agent_enabled</span>
            <div className="mt-2 flex items-center gap-2">
              <span
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  data?.flags.agent_enabled ? "bg-emerald-400" : "bg-rose-400"
                }`}
              />
              <span className="font-mono text-base font-semibold text-foreground">
                {data?.flags.agent_enabled ? "Enabled" : "Disabled"}
              </span>
            </div>
            <p className="mt-2 text-xs text-secondary">
              {data?.flags.agent_enabled
                ? "AI shopping agent can propose purchases."
                : "AI shopping agent is disabled by flag."}
            </p>
          </div>
        </div>
      </section>

      {/* Pending Proposals Section */}
      <section className="mb-10">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Pending Proposals ({data?.pending.length ?? 0})
          </h2>
          <button
            onClick={load}
            className="flex items-center gap-1 text-xs text-secondary hover:text-foreground"
          >
            <RefreshCw size={12} />
            Refresh
          </button>
        </div>

        {data?.pending && data.pending.length > 0 ? (
          <div className="space-y-4">
            {data.pending.map((p) => (
              <div key={p.id} className="rounded-xl border border-line bg-surface p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                      <span>{p.id}</span>
                      <span>•</span>
                      <span>{new Date(p.created_at).toLocaleString()}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-2">
                      {p.cited_seqs.map((seq) => (
                        <span
                          key={seq}
                          className="rounded bg-rose-500/10 px-2 py-0.5 font-mono text-xs font-medium text-rose-400"
                        >
                          Cites Ledger #{seq}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleReject(p.id)}
                      disabled={busy !== null}
                      className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-secondary transition hover:bg-rose-500/10 hover:text-rose-400 disabled:opacity-50"
                    >
                      <X size={14} />
                      Reject
                    </button>
                    <button
                      onClick={() => handleApprove(p.id)}
                      disabled={busy !== null}
                      className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                    >
                      <Check size={14} />
                      Approve & Apply
                    </button>
                  </div>
                </div>

                <div className="mt-4 rounded-lg border border-line/60 bg-background/50 p-3.5">
                  <div className="text-xs font-medium text-muted-foreground">AI Advisor Reasoning:</div>
                  <p className="mt-1 text-sm leading-relaxed text-foreground">{p.reason}</p>
                </div>

                <div className="mt-4 border-t border-line/60 pt-3">
                  <div className="text-xs font-medium text-muted-foreground">Proposed Changes:</div>
                  <div className="mt-2 flex flex-wrap gap-3 font-mono text-xs">
                    {p.changes.gate_mode && (
                      <div className="rounded border border-line bg-background px-2.5 py-1">
                        <span className="text-secondary">gate_mode:</span>{" "}
                        <span className="font-semibold text-accent">{p.changes.gate_mode}</span>
                      </div>
                    )}
                    {p.changes.max_spend_per_purchase !== undefined && (
                      <div className="rounded border border-line bg-background px-2.5 py-1">
                        <span className="text-secondary">max_spend_per_purchase:</span>{" "}
                        <span className="font-semibold text-accent">
                          ${(p.changes.max_spend_per_purchase / 100).toFixed(2)}
                        </span>
                      </div>
                    )}
                    {p.changes.agent_enabled !== undefined && (
                      <div className="rounded border border-line bg-background px-2.5 py-1">
                        <span className="text-secondary">agent_enabled:</span>{" "}
                        <span className="font-semibold text-accent">{String(p.changes.agent_enabled)}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-line p-8 text-center text-sm text-secondary">
            No pending proposals. When a mandate violation is logged in observe mode, the Flag Advisor will propose
            a change here. You can also click &ldquo;Analyze Violation&rdquo; above to run the advisor on existing ledger violations.
          </div>
        )}
      </section>

      {/* Resolved Proposals History */}
      {data?.resolved && data.resolved.length > 0 && (
        <section>
          <h2 className="mb-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Proposal History ({data.resolved.length})
          </h2>
          <div className="space-y-3">
            {data.resolved.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-line bg-surface/60 p-3.5 text-xs"
              >
                <div className="flex items-center gap-3">
                  <span
                    className={`rounded px-2 py-0.5 font-mono font-semibold uppercase ${
                      p.status === "APPROVED"
                        ? "bg-emerald-500/10 text-emerald-400"
                        : "bg-rose-500/10 text-rose-400"
                    }`}
                  >
                    {p.status}
                  </span>
                  <span className="font-mono text-muted-foreground">{p.id}</span>
                  <span className="text-secondary">{p.reason}</span>
                </div>
                <div className="font-mono text-muted-foreground">
                  {p.resolved_at ? new Date(p.resolved_at).toLocaleString() : ""}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
