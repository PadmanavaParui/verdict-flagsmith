"use client";

import { usePathname } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { MODE_EVENT, type Mode } from "@/components/ModeSwitch";

/** Pages that have nothing to do with payments, where the payment gate's mode would only distract. */
const NOT_PAYMENTS = ["/flags"];

function subscribe(onChange: () => void) {
  window.addEventListener(MODE_EVENT, onChange);
  return () => window.removeEventListener(MODE_EVENT, onChange);
}

function readMode(): Mode | null {
  const gate = document.documentElement.dataset.gate;
  return gate === "ENFORCE" || gate === "OBSERVE" ? gate : null;
}

/**
 * While the payment gate only observes, a bar says so: across the top on wide screens, along the bottom on
 * phones (so it never covers the logo or the menu). Hidden on the Flags page, which the payment gate doesn't touch.
 */
export function ObserveBar() {
  const pathname = usePathname();
  // ModeSwitch writes the mode to <html data-gate> and announces each change with MODE_EVENT.
  const mode = useSyncExternalStore(subscribe, readMode, () => null);

  const show = mode === "OBSERVE" && !NOT_PAYMENTS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  // Lets the content make room for the bar (see globals.css).
  useEffect(() => {
    const root = document.documentElement;
    if (show) root.dataset.observeBar = "";
    else delete root.dataset.observeBar;
  }, [show]);

  if (!show) return null;
  return (
    <div
      data-testid="observe-banner"
      role="status"
      className="fade-in fixed inset-x-0 bottom-0 z-30 flex min-h-11 items-center justify-center gap-2 bg-[#f2c14e] px-4 py-2 text-center text-xs font-medium text-foreground shadow-[0_-1px_0_rgba(20,18,16,0.12)] sm:text-sm lg:top-0 lg:bottom-auto lg:left-64 lg:min-h-9 lg:py-0 lg:shadow-[0_1px_0_rgba(20,18,16,0.12)]"
    >
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-foreground/70" />
      Observe mode: the payment gate records what it would have decided but stops nothing.
    </div>
  );
}
