import { getTranslations } from "next-intl/server";
import { activeFields } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { leadCompany, type LeadSubject } from "@/lib/lead-company";
import { CreateCompanySheet, LinkCompanyButton } from "./create-company-sheet";

/** 018: at the empty company field of a person or deal: a new company on the spot, or the one its contact has. */
export async function CreateCompany({ subject }: { subject: LeadSubject }) {
  const [found, fields, t] = await Promise.all([withoutQueryValues(leadCompany(subject)), activeFields("company"), getTranslations("companies.lead")]);
  if (!found) return null;
  if (found.contactCompany) return <LinkCompanyButton subject={subject} company={found.contactCompany} />;
  const { person, deals, name, website, similar } = found;
  const links = !person ? t("forDeal") : t(subject.type === "deal" ? "forContact" : "forPerson", { person, deals });
  return <CreateCompanySheet subject={subject} fields={fields} lead={{ name, website, similar, links }} />;
}
