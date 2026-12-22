import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { brand } from "@/components/app-brand";
import { AuthLayout } from "@/components/auth-layout";
import { resumeAuthorize } from "@/lib/oauth-grants";
import { requireMember } from "@/lib/session";
import { NewPasswordForm } from "./new-password-form";

export default async function NewPasswordPage({ searchParams }: PageProps<"/new-password">) {
  const [{ user }, query] = await Promise.all([requireMember({ allowMustChangePassword: true }), searchParams]);
  if (!user.mustChangePassword) redirect("/");
  const t = await getTranslations("newPassword");
  return (
    <AuthLayout brand={brand} title={t("title")} description={t("body")}>
      <NewPasswordForm resume={resumeAuthorize(query)} />
    </AuthLayout>
  );
}
