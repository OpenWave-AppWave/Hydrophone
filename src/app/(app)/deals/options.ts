import { companyOptions } from "@/lib/companies";
import { fullName } from "@/lib/crm-input";
import { personOptions } from "@/lib/people";
import { activeMembers } from "@/lib/team";

/** Choices of the deal form: companies, people with their company, active members. */
export async function dealFormOptions() {
  const [companies, people, owners] = await Promise.all([companyOptions(), personOptions(), activeMembers()]);
  return { companies, people: people.map((p) => ({ id: p.id, name: fullName(p), companyId: p.companyId })), owners };
}
