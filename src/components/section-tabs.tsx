"use client";

import { cn } from "cn";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Sub-navigation of a section; the first tab is active unless another tab's path matches, or `current` names it. */
export function SectionTabs({ label, tabs, current }: { label: string; tabs: { href: string; label: string }[]; current?: string }) {
  const pathname = usePathname();
  const match = current ?? tabs.slice(1).find((tab) => pathname.startsWith(tab.href))?.href ?? tabs[0].href;
  return (
    <nav aria-label={label}>
      <ul className="flex flex-wrap gap-1 border-b border-border">
        {tabs.map((tab) => (
          <li key={tab.href}>
            <Link
              href={tab.href}
              aria-current={tab.href === match ? "page" : undefined}
              className={cn(
                "-mb-px inline-flex h-9 items-center border-b-2 border-transparent px-3 text-sm font-medium text-text-secondary hover:text-foreground max-md:h-11",
                tab.href === match && "border-brand-ink text-foreground",
              )}
            >
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
