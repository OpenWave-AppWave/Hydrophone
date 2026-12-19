import { companyName } from "@/lib/companies";
import { fullName } from "@/lib/crm-input";
import { getPerson } from "@/lib/people";
import { activePipelines } from "@/lib/pipelines";
import { activeMembers } from "@/lib/team";

/**
 * Choices of the deal form: active members, active pipelines with their stages, and the picked company and person by name
 * (people and companies are searched as the member types, never sent in bulk). A missing pick comes back null.
 */
export async function dealFormOptions(picked: { companyId: string | null; personId: string | null }) {
  const [owners, pipelines, company, person] = await Promise.all([
    activeMembers(),
    activePipelines(),
    picked.companyId ? companyName(picked.companyId) : null,
    picked.personId ? getPerson(picked.personId) : null,
  ]);
  return {
    owners,
    pipelines,
    company: company === null ? null : { id: picked.companyId!, name: company },
    person: person && { id: person.id, name: fullName(person), companyId: person.companyId, companyName: person.companyName },
  };
}
