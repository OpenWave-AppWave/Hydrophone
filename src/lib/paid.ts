import { allow } from "@/lib/rate-limit";
import { warsawToday } from "@/lib/warsaw";

/** Paid AI calls one member may start by hand over and over in a Warsaw day: research, reading or transcribing a note again, tests of a model. */
export const PAID_PER_DAY = 100;

/** Counts one and says whether it is still within the day's limit; the error code is `paid_used_up`. */
export const mayStartPaid = (memberId: string, now = new Date()) => allow(`paid:${memberId}:${warsawToday(now)}`, PAID_PER_DAY, 86_400_000, now.getTime());
