"use client";

import { useEffect, useState } from "react";

export type Mode = "ENFORCE" | "OBSERVE";

/** Other parts of a page listen for this to stay in step with the switch. */
export const MODE_EVENT = "gate-mode-changed";

/**
 * The Enforce / Observe switch for the payment gate. It sits in the sidebar of every page; ObserveBar shows
 * a bar on payment pages while the gate only observes, because in that mode nothing is stopped.
 */
export function ModeSwitch() {
  const [mode, setMode] = useState<Mode | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "saving" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/mode")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => {
        if (cancelled) return;
        setMode(j.mode);
        setState("ready");
      })
      .catch(() => !cancelled && setState("error"));
    return () => {
      cancelled = true;
    };
  }, []);

  async function change(next: Mode) {
    if (next === mode || state === "saving") return;
    setState("saving");
    try {
      const res = await fetch("/api/mode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: next }) });
      if (!res.ok) throw new Error(String(res.status));
      setMode(next);
      setState("ready");
    } catch {
      setState("error");
    }
  }

  // Tells the Observe bar (and anything else listening) the current mode, including the first one loaded.
  useEffect(() => {
    if (!mode) return;
    document.documentElement.dataset.gate = mode;
    window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: mode }));
  }, [mode]);

  const option = (value: Mode, label: string, activeClass: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === value}
      data-testid={`mode-${value}`}
      disabled={state === "loading" || state === "saving"}
      onClick={() => change(value)}
      className={`h-7 flex-1 rounded-md px-3 text-sm font-medium transition-colors duration-150 disabled:cursor-wait ${mode === value ? activeClass : "text-background/70 hover:text-background"}`}
    >
      {label}
    </button>
  );

  return (
    <>
      <div>
        <p className="flex items-center justify-between px-0.5 pb-2 text-xs text-background/50">
          <span>Payment gate mode</span>
          {state === "loading" && <span>Loading…</span>}
        </p>
        <div role="radiogroup" aria-label="Payment gate mode" className="flex gap-0.5 rounded-lg border border-white/15 bg-white/10 p-0.5">
          {option("ENFORCE", "Enforce", "bg-background text-ok")}
          {option("OBSERVE", "Observe", "bg-background text-warn")}
        </div>
        <p className="hidden px-0.5 pt-2 text-xs leading-relaxed text-background/60 lg:block">
          {mode === "OBSERVE" ? "Records what it would have decided. Stops nothing." : "Stops anything outside your signed rules."}
        </p>
        {state === "error" && (
          <span role="alert" className="mt-1 block text-xs text-[#ff9b90]">
            Could not read or change the mode. Reload.
          </span>
        )}
      </div>
    </>
  );
}
