"use client";

import { useTranslations } from "next-intl";
import { ConfirmEnd } from "@/app/(app)/integrations/api-keys";
import { useToast } from "@/components/toast";
import { revokeInviteAction } from "./actions";

export function RevokeInvite({ id, email }: { id: string; email: string }) {
  const t = useTranslations();
  const toast = useToast();
  return (
    <ConfirmEnd
      label={t("team.invites.revoke")}
      ariaLabel={t("team.invites.revokeFor", { email })}
      title={t("team.invites.revokeTitle", { email })}
      body={t("team.invites.revokeBody")}
      confirm={t("team.invites.revoke")}
      onConfirm={async () => {
        const result = await revokeInviteAction(id);
        toast(result.ok ? { title: t("team.invites.revoked") } : { variant: "error", title: t(`errors.${result.error}`) });
      }}
    />
  );
}
