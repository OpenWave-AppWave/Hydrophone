// Calendar days in Europe/Warsaw as `YYYY-MM-DD` strings: what "today" means for every member (one team, one zone).
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit" });
const hourFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", hour: "2-digit", hourCycle: "h23" });

export const warsawToday = (now: Date) => dayFormat.format(now);
export const warsawHour = (now: Date) => Number(hourFormat.format(now));

/** The instant a Warsaw calendar day starts: 23:00 UTC the day before in winter, 22:00 in summer. */
export function warsawMidnight(date: string) {
  const utc = Date.parse(`${date}T00:00:00Z`);
  const offset = [1, 2].find((h) => warsawToday(new Date(utc - h * 3_600_000)) === date && warsawToday(new Date(utc - h * 3_600_000 - 1)) !== date) ?? 1;
  return new Date(utc - offset * 3_600_000);
}

/** `date` plus `n` calendar days; pure date arithmetic, so DST changes cannot shift it. */
export const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
