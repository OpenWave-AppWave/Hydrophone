import { randomInt } from "node:crypto";

/** A random checksum-valid NIP, so data-layer tests never collide with each other or with e2e records. */
export function randomNip(): string {
  for (;;) {
    const nip = Array.from({ length: 9 }, () => randomInt(10)).join("");
    const check = [6, 5, 7, 2, 3, 4, 5, 6, 7].reduce((total, weight, i) => total + weight * Number(nip[i]), 0) % 11;
    if (check < 10) return nip + check;
  }
}
