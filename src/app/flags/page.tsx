"use client";

import { Bot, Check, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Orb, OrbPanel } from "@/components/Orb";
import { atLeast } from "@/ui/min-duration";
import type { FlagState, LastChange } from "@/flags/flagsmith";
import type { FlagChange } from "@/flags/gate";
import type { FlagPolicy } from "@/flags/policy";

type Env = { name: string; rule: string; flags: (FlagState & { last_change?: LastChange | null })[]; error: string | null };
type Data = { source: "flagsmith" | "fake"; policy: FlagPolicy; environments: Env[]; changes: FlagChange[] };
type Notice = { tone: "ok" | "bad" | "warn"; text: string } | null;
type AgentRun = { text: string; steps: { tool: string; input: Record<string, unknown>; output: Record<string, unknown> }[] };

const EXAMPLES = ["Turn on new_checkout everywhere", "Switch dark_mode off in development", "Turn on the payments kill switch in production"];

const STATUS_BADGE: Record<FlagChange["status"], string> = {
  APPLIED: "badge-ok",
  AWAITING_APPROVAL: "badge-warn",
  APPLYING: "badge-warn",
  BLOCKED: "badge-bad",
  FAILED: "badge-bad",
  REJECTED: "badge",
  REVERTED: "badge",
};
const RULE_TEXT: Record<string, string> = { AUTO: "agents may change", APPROVAL: "a person approves every change", BLOCKED: "agents blocked" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-29T13:17:28.000Z" -> "29 Nov, 13:17 UTC": short, and the same on the server and in every browser. */
const time = (ts: string) => {
  const m = /^\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(ts);
  return m ? `${Number(m[2])} ${MONTHS[Number(m[1]) - 1]}, ${m[3]} UTC` : ts;
};
const what = (c: Pick<FlagChange, "enabled" | "value">) => `${c.enabled ? "on" : "off"}${c.value !== null ? `, value ${JSON.stringify(c.value)}` : ""}`;

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message ?? `Request failed (${res.status}).`);
  return json as T;
}

const TOKEN_KEY = "verdict-approver-token";
function storedToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Approve, reject or undo. If the server requires the approver token, ask the person once and retry. */
async function decide<T>(id: string, action: string): Promise<T> {
  const send = (token: string) =>
    fetch(`/api/flags/changes/${id}`, { method: "POST", headers: { "Content-Type": "application/json", "x-verdict-approver": token }, body: JSON.stringify({ action }) });
  let res = await send(storedToken());
  if (res.status === 401) {
    const token = window.prompt("This server requires the approver token to approve, reject or undo changes.") ?? "";
    if (!token) throw new Error("No approver token given. Nothing was changed.");
    res = await send(token);
    if (res.ok) {
      try {
        sessionStorage.setItem(TOKEN_KEY, token);
      } catch {
        // Not remembered; the person is asked again next time.
      }
    }
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.message ?? `Request failed (${res.status}).`);
  return json as T;
}

export default function FlagsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [task, setTask] = useState(EXAMPLES[0]);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentRun, setAgentRun] = useState<AgentRun | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);

  async function runAgent() {
    setAgentBusy(true);
    setAgentRun(null);
    setAgentError(null);
    try {
      setAgentRun(await getJson<AgentRun>("/api/flags/agent", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ task }) }));
      await load();
      void loadHistory();
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : "The agent run failed.");
    } finally {
      setAgentBusy(false);
    }
  }

  // Who last changed each flag, from Flagsmith's version history: one call per flag, so refreshed less often.
  const [lastChanges, setLastChanges] = useState<Record<string, LastChange | null>>({});

  const load = useCallback(async (first = false) => {
    try {
      const next = getJson<Data>("/api/flags");
      setData(await (first ? atLeast(next) : next));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load the flags.");
    }
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const d = await getJson<Data>("/api/flags?history=1");
      setLastChanges(Object.fromEntries(d.environments.flatMap((e) => e.flags.map((f) => [`${e.name}/${f.feature}`, f.last_change ?? null]))));
    } catch {
      // History is extra information; the page works without it.
    }
  }, []);

  useEffect(() => {
    // New proposals arrive from agents over MCP, so keep the page current.
    const first = setTimeout(() => {
      void load(true);
      void loadHistory();
    }, 0);
    const t = setInterval(() => void load(), 4000);
    const h = setInterval(loadHistory, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      clearInterval(h);
    };
  }, [load, loadHistory]);

  async function act(id: string, action: "approve" | "reject" | "revert") {
    setBusy(id + action);
    setNotice(null);
    try {
      const r = await atLeast(decide<{ message: string; change: FlagChange }>(id, action));
      setNotice({ tone: r.change.status === "APPLIED" ? "ok" : r.change.status === "FAILED" ? "bad" : "warn", text: r.message });
      await load();
      void loadHistory();
    } catch (err) {
      setNotice({ tone: "bad", text: err instanceof Error ? err.message : "That did not work. Try again." });
    } finally {
      setBusy(null);
    }
  }

  const waiting = data?.changes.filter((c) => c.status === "AWAITING_APPROVAL") ?? [];
  const history = data?.changes.filter((c) => c.status !== "AWAITING_APPROVAL") ?? [];

  return (
    <main className="page">
      <p className="eyebrow">Feature flags</p>
      <h1 className="page-title mt-1">Flags</h1>
      <p className="lede">
        AI agents propose Flagsmith flag changes through Verdict&apos;s MCP server. Plain code checks each one against the policy: it is applied at
        once, held here for a person, or blocked. The agent never holds the Flagsmith key, and every step goes into the ledger.
      </p>

      {loadError && (
        <p role="alert" className="notice notice-bad mt-6">
          {loadError}
        </p>
      )}
      {!data && !loadError && (
        <div className="mt-8" aria-busy="true">
          <OrbPanel state="connecting" title="Reading Flagsmith" detail="Loading every environment's flags" />
        </div>
      )}

      {data && (
        <>
          {data.source === "fake" && (
            <p className="notice notice-warn mt-6">No FLAGSMITH_API_KEY is set, so this page is using an in-memory stand-in for Flagsmith.</p>
          )}

          <section className="card mt-8" aria-label="Ask the agent">
            <div className="flex items-center gap-2">
              <Bot aria-hidden="true" size={18} strokeWidth={1.5} />
              <h2 className="text-base font-semibold">Ask the agent</h2>
            </div>
            <p className="mt-1 text-sm text-secondary">
              A built-in AI agent with the same two flag tools an MCP client gets: read flags, propose a change. Or connect your own agent to{" "}
              <code className="font-mono">/api/mcp</code>.
            </p>
            <form
              className="mt-3 flex flex-wrap gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!agentBusy && task.trim()) void runAgent();
              }}
            >
              <input aria-label="Task for the agent" className="field min-w-0 flex-1" value={task} maxLength={500} onChange={(e) => setTask(e.target.value)} />
              <button type="submit" className="btn btn-primary" disabled={agentBusy || !task.trim()}>
                {agentBusy && <Orb state="solving" onDark />}
                {agentBusy ? "Working…" : "Run"}
              </button>
            </form>
            <div className="mt-2 flex flex-wrap gap-2">
              {EXAMPLES.map((ex) => (
                <button key={ex} type="button" className="btn btn-sm" disabled={agentBusy} onClick={() => setTask(ex)}>
                  {ex}
                </button>
              ))}
            </div>
            {agentError && <p role="alert" className="notice notice-bad mt-3">{agentError}</p>}
            {agentRun && (
              <div className="rise mt-4 space-y-2" data-testid="agent-run">
                <ol className="space-y-1 font-mono text-xs text-secondary">
                  {agentRun.steps.map((st, i) => (
                    <li key={i}>
                      {st.tool === "list_flags" ? (
                        <>read flags in {String(st.input.environment)}</>
                      ) : (
                        <>
                          proposed {String(st.input.feature)} {st.input.enabled ? "on" : "off"} in {String(st.input.environment)} →{" "}
                          <span className={`badge ${st.output.decision === "ALLOW" ? "badge-ok" : st.output.decision === "ESCALATE" ? "badge-warn" : "badge-bad"}`}>
                            {String(st.output.decision)}
                            {st.output.rule ? ` · ${String(st.output.rule)}` : ""}
                          </span>
                        </>
                      )}
                    </li>
                  ))}
                </ol>
                <p className="text-sm">{agentRun.text}</p>
              </div>
            )}
          </section>

          <section className="mt-8" aria-label="Waiting for you">
            <h2 className="text-base font-semibold">Waiting for you {waiting.length > 0 && <span className="badge badge-warn ml-2">{waiting.length}</span>}</h2>
            {waiting.length === 0 ? (
              <p className="card mt-3 text-sm text-muted">Nothing is waiting. Changes the gate escalates appear here for you to approve or reject.</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {waiting.map((c) => (
                  <li key={c.id} data-testid="waiting-change" className="card rise">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="min-w-0">
                        <p className="font-mono text-sm font-semibold">
                          {c.feature} <span className="font-normal text-muted">in</span> {c.environment}
                        </p>
                        <p className="mt-1 text-sm">
                          {c.before ? what(c.before) : "unknown"} → <span className="font-semibold">{what(c)}</span>
                        </p>
                        <p className="mt-2 text-sm text-secondary">
                          The agent&apos;s reason: <q>{c.reason}</q>
                        </p>
                        <p className="mt-1 text-xs text-muted">
                          Escalated by rule {c.rule} · {c.source} · {time(c.created_at)}
                        </p>
                      </div>
                      <div className="flex gap-3">
                        <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => act(c.id, "approve")}>
                          {busy === c.id + "approve" ? <Orb state="working" onDark /> : <Check aria-hidden="true" size={16} strokeWidth={1.5} />}
                          Approve
                        </button>
                        <button type="button" className="btn" disabled={busy !== null} onClick={() => act(c.id, "reject")}>
                          <X aria-hidden="true" size={16} strokeWidth={1.5} />
                          Reject
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {notice && (
            <p role="status" className={`notice notice-${notice.tone} rise mt-4`}>
              {notice.text}
            </p>
          )}

          <section className="mt-8 grid gap-4 lg:grid-cols-2" aria-label="Environments">
            {data.environments.map((env) => (
              <div key={env.name} className="card min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <h2 className="font-mono text-base font-semibold">{env.name}</h2>
                  <span className={`badge ${env.rule === "AUTO" ? "badge-ok" : env.rule === "APPROVAL" ? "badge-warn" : "badge-bad"}`}>{RULE_TEXT[env.rule] ?? env.rule}</span>
                </div>
                {env.error ? (
                  <p className="notice notice-bad mt-3 text-sm">{env.error}</p>
                ) : (
                  <ul className="mt-3 [&>li+li]:border-t [&>li+li]:border-t-line">
                    {env.flags.map((f) => (
                      <li key={f.feature} className="flex items-center justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <p className="font-mono text-sm">{f.feature}</p>
                          {(f.description || f.value !== null) && (
                            <p className="truncate text-xs text-muted">
                              {[f.description, f.value !== null ? `value ${JSON.stringify(f.value)}` : null].filter(Boolean).join(" · ")}
                            </p>
                          )}
                          {lastChanges[`${env.name}/${f.feature}`] && (
                            <p className={`text-xs ${lastChanges[`${env.name}/${f.feature}`]!.byVerdict ? "text-muted" : "text-warn"}`} title={lastChanges[`${env.name}/${f.feature}`]!.note ?? undefined}>
                              {lastChanges[`${env.name}/${f.feature}`]!.byVerdict ? "Last changed through Verdict" : "Last changed directly in Flagsmith"} · <span className="whitespace-nowrap">{time(lastChanges[`${env.name}/${f.feature}`]!.at)}</span>
                            </p>
                          )}
                        </div>
                        <span className={`state-pill ${f.enabled ? "state-pill-on" : ""}`}>
                          <span aria-hidden="true" className="state-dot" />
                          {f.enabled ? "On" : "Off"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </section>

          <section className="card mt-4" aria-label="Policy">
            <h2 className="text-base font-semibold">The policy</h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-secondary">
              {Object.entries(data.policy.environments).map(([name, rule]) => (
                <li key={name}>
                  <span className="font-mono">{name}</span>: {RULE_TEXT[rule]}
                </li>
              ))}
              <li>Never changed by an agent: {data.policy.frozen_flags.map((f) => <code key={f} className="mx-0.5 font-mono">{f}</code>)}</li>
              <li>A person approves every change to: {data.policy.protected_flags.map((f) => <code key={f} className="mx-0.5 font-mono">{f}</code>)}</li>
              <li>After {data.policy.max_auto_changes_per_hour} unattended changes in an hour, the rest wait for a person.</li>
              <li>If a person changed a flag directly in Flagsmith in the last {data.policy.manual_change_hold_hours} hours, an agent cannot override it without a person.</li>
              <li>Agents cannot create flags, and a change that changes nothing is refused.</li>
            </ul>
          </section>

          <section className="mt-8" aria-label="History">
            <h2 className="text-base font-semibold">Proposed changes, newest first</h2>
            {history.length === 0 ? (
              <p className="card mt-3 text-sm text-muted">No changes yet. Connect an agent to /api/mcp and ask it to change a flag.</p>
            ) : (
              <ol className="card mt-3 !p-0 [&>li+li]:border-t [&>li+li]:border-t-line">
                {history.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="font-mono text-sm">
                        {c.feature} → {what(c)} <span className="text-muted">in {c.environment}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-muted">
                        {c.rule ? `Rule ${c.rule}` : "Inside the policy"} · <q>{c.reason}</q> · {time(c.created_at)}
                      </p>
                      {c.error && <p className="mt-1 text-xs text-bad">{c.error}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      {c.status === "APPLIED" && c.before && (
                        <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => act(c.id, "revert")} title="Put the flag back as it was before this change">
                          {busy === c.id + "revert" ? <Orb state="working" /> : <Undo2 aria-hidden="true" size={14} strokeWidth={1.5} />}
                          Undo
                        </button>
                      )}
                      <span className={`badge ${STATUS_BADGE[c.status]}`}>{c.status.replace("_", " ").toLowerCase()}</span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </main>
  );
}
