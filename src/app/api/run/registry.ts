import { sendTestPushAction } from "@/app/(app)/account/actions";
import { confirmResearchAction, lookupNipAction, researchCompanyAction } from "@/app/(app)/companies/actions";
import { saveAiKeyAction, saveGusKeyAction, saveSmtpAction, sendSmtpTestAction, testAiAction } from "@/app/(app)/integrations/actions";

/**
 * Server Actions that wait on the network (SMTP, speech and AI providers, push services). The browser calls them through
 * `/api/run/<name>` (`runLong`), because Next.js runs Server Actions one at a time per tab: a 20-second test would
 * hold up every other click. Each still starts with `requireMember()` and validates its input.
 */
export const LONG_ACTIONS = {
  saveSmtp: saveSmtpAction,
  sendSmtpTest: sendSmtpTestAction,
  saveAiKey: saveAiKeyAction,
  testAi: testAiAction,
  sendTestPush: sendTestPushAction,
  // 013: the public registers (and the research queue) answer in seconds.
  lookupNip: lookupNipAction,
  researchCompany: researchCompanyAction,
  confirmResearch: confirmResearchAction,
  saveGusKey: saveGusKeyAction,
};
export type LongActions = typeof LONG_ACTIONS;
