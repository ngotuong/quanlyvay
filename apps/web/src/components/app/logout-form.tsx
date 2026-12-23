"use client";

import type { ReactNode } from "react";

// A deliberate sign-out is the only time the badge is cleared without a verified count of 0.
export function LogoutForm({ action, children }: { action: () => Promise<void>; children: ReactNode }) {
  return (
    <form
      action={action}
      onSubmit={() => {
        try {
          if ("clearAppBadge" in navigator) void navigator.clearAppBadge().catch(() => undefined);
        } catch { /* Badging is optional and must never block sign-out. */ }
      }}
    >
      {children}
    </form>
  );
}
