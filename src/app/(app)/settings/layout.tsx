import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";
import { requireMember } from "@/lib/session";

/** Settings of the team's CRM data (FR-015): one tab per section, Fields (007) and Pipelines (008). */
export default async function SettingsLayout({ children }: { children: ReactNode }) {
  await requireMember();
  const t = await getTranslations("settings");
  return (
    <div className="grid w-full max-w-work gap-6">
      <PageHeader title={t("title")} description={t("description")} />
      <SectionTabs
        label={t("sections")}
        tabs={[
          { href: "/settings/fields", label: t("tabs.fields") },
          { href: "/settings/pipelines", label: t("tabs.pipelines") },
        ]}
      />
      {children}
    </div>
  );
}
