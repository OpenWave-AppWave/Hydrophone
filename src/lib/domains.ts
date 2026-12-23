import { domainOf } from "@/lib/research/run";

// Free mail providers: an address there says nothing about a company. The same list as in MailOcean.
const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "icloud.com", "me.com", "aol.com",
  "proton.me", "protonmail.com", "gmx.com", "gmx.net", "gmx.de", "web.de", "mail.com", "yandex.com", "zoho.com",
  "wp.pl", "o2.pl", "onet.pl", "onet.eu", "op.pl", "interia.pl", "interia.eu", "poczta.fm", "tlen.pl", "gazeta.pl", "vp.pl", "int.pl", "spoko.pl", "buziaczek.pl",
]);
/** The company's domain in an email address; null at a free mail provider. */
export function mailDomain(email: string | null | undefined) {
  const domain = domainOf(email && `https://${email.slice(email.lastIndexOf("@") + 1)}`);
  return domain && !FREE_MAIL.has(domain) ? domain : null;
}

// Sites where many companies have a page: the domain is not the company's.
const SHARED = ["facebook.com", "instagram.com", "linkedin.com", "x.com", "twitter.com", "youtube.com", "tiktok.com", "google.com", "linktr.ee", "allegro.pl", "olx.pl", "booksy.com", "pinterest.com", "github.com"];
/** The domain that is the company's own; null for a profile on a shared site. */
export function ownDomain(website: string | null | undefined) {
  const domain = domainOf(website);
  return domain && !SHARED.some((s) => domain === s || domain.endsWith(`.${s}`)) ? domain : null;
}
