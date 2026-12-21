import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { brand } from "@/components/app-brand";
import { AuthLayout } from "@/components/auth-layout";
import { buttonVariants } from "@/components/ui/button";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("offline"))("title") };
}

/**
 * What the service worker (public/sw.js) shows when a page cannot load without a connection. Cached once at install,
 * so it must hold nothing about the member: no session read, no data.
 */
export default async function OfflinePage() {
  const t = await getTranslations("offline");
  return (
    <AuthLayout brand={brand} title={t("title")} description={t("body")}>
      {/* Link renders a plain anchor, so it also works in the cached copy without its scripts. */}
      <Link href="/" className={buttonVariants()}>
        {t("retry")}
      </Link>
    </AuthLayout>
  );
}
