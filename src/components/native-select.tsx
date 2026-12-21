// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import type { ComponentProps } from "react";

import { controlClass } from "@/components/ui/control";

/**
 * Native select styled like Input: keyboard, mobile pickers and screen readers come from the browser.
 * State map (Select): idle · hover · focus · open (platform) · invalid · disabled. The chevron follows the text colour.
 * `wrapperClassName` sizes the box (the select fills it); `className` still reaches the select for existing callers.
 */
export function NativeSelect({ className, wrapperClassName, ...props }: ComponentProps<"select"> & { wrapperClassName?: string }) {
  return (
    <span className={cn("relative inline-flex max-w-full min-w-0", wrapperClassName)}>
      <select
        className={cn(controlClass, "h-8 cursor-pointer appearance-none truncate py-0 pr-8 pl-2.5", className)}
        {...props}
      />
      <ChevronDown aria-hidden="true" strokeWidth={1.5} className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
    </span>
  );
}
