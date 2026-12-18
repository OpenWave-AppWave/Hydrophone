"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useSignOut } from "@/components/sign-out-dialog";
import { Button } from "@/components/ui/button";

export function SignOutButton() {
  const t = useTranslations("common");
  const router = useRouter();
  const [signOut, dialog] = useSignOut(() => router.refresh());
  return (
    <>
      {dialog}
      <Button variant="secondary" onClick={() => void signOut()}>
        {t("signOut")}
      </Button>
    </>
  );
}
