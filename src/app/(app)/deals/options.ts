import { companyOptions } from "@/lib/companies";
import { fullName } from "@/lib/crm-input";
import { personOptions } from "@/lib/people";
import { activePipelines } from "@/lib/pipelines";
import { activeMembers } from "@/lib/team";

/** Choices of the deal form: companies, people with their company, active members, active pipelines with their stages. */
export async function dealFormOptions() {
  const [companies, people, owners, pipelines] = await Promise.all([companyOptions(), personOptions(), activeMembers(), activePipelines()]);
  return { companies, people: people.map((p) => ({ id: p.id, name: fullName(p), companyId: p.companyId })), owners, pipelines };
}
