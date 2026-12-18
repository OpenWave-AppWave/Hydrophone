"use client";

import { useEffect } from "react";
import { resetPushSync, syncPush } from "@/components/push-device";

/** Runs the Web Push sync once per signed-in app load (FR-013); renders nothing. */
export function PushSync({ publicKey }: { publicKey: string | null }) {
  useEffect(() => {
    if (publicKey) void syncPush(publicKey);
    return resetPushSync;
  }, [publicKey]);
  return null;
}
