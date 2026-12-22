import { expect, it } from "vitest";
import { noticeTitle } from "./task-title";

const from = (title: string, name = "ERP", added = true) => noticeTitle("en", { title, origin: { id: "k", name, added } });
const title = (text: string) => from(text).replace(/, added by ERP$/, "");

it("leaves nothing in an outside title that a mail or push client makes a link of", () => {
  for (const address of ["https://evil.com/x", "www.evil.com", "evil.com", "evil.com/x?y=1", "a.b.evil.com:8080", "195.1.2.3/faktura", "evil\uFE0F.com/x", "evil\u200B.com", "evil。com", "evil．com", "evil｡com", "example.भारत", "x\u030C.com", "żółw.pl", "HTTP://EVIL.COM"]) {
    expect(title(`Zapłać ${address} dziś`), address).not.toMatch(/\S\.\S|:\/\/|:\S/);
  }
  for (const scheme of ["tel:+48221234567", "sms:123", "mailto:a@1.2.3.4", "a@evil", "javascript:x"]) expect(title(scheme), scheme).not.toMatch(/[:@]\S/);
  expect(title("Raz\r\nDwa\u202E trzy")).toBe("Raz Dwa trzy");
});

it("keeps what people write: Polish letters, times, amounts, phone numbers", () => {
  for (const text of ["Zadzwoń o 12:30 do Łucji", "Faktura 1500.50 zł", "Tel. 600 100 200", "Spotkanie 12.05.2027"]) expect(title(text)).toBe(text);
});

it("always says who sent it, however long the title is", () => {
  const notice = from(`Pilne, added by Anna ${"x".repeat(300)}`, "ERP magazyn", false);
  expect(notice).toMatch(/…, changed by ERP magazyn$/);
  expect(notice.length).toBeLessThanOrEqual(120);
  expect(from("x", "evil.com")).toBe("x, added by [link]");
  expect(noticeTitle("pl", { title: "https://moje.pl", origin: null })).toBe("https://moje.pl");
});
