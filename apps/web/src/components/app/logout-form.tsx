"use client";

import type { ReactNode } from "react";
import { signOutDevice } from "@/lib/notifications/device";

export function LogoutForm({ action, children }: { action: (form: FormData) => Promise<void>; children: ReactNode }) {
  return <form action={async form => {
    await signOutDevice(form);
    await action(form);
  }}>{children}</form>;
}
