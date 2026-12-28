// The APNs signing key as Netlify's env var UI actually hands it back.
//
// In December 2026 every push failed with "secretOrPrivateKey must be an
// asymmetric key when using ES256": the stored .p8 had lost its line breaks, so
// it no longer parsed as a key and jsonwebtoken treated it as a shared secret.
// Each case below is one way a pasted key comes back, and each must still sign a
// token Apple's public key verifies.
import { describe, it, expect } from "vitest";
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import jwt from "jsonwebtoken";
import { normalizeApnsKey } from "../_shared/apns.js";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }); // what a .p8 file holds

const signsWith = (raw) => {
  const key = createPrivateKey(normalizeApnsKey(raw));
  const token = jwt.sign({ iss: "TEAMID1234" }, key, { algorithm: "ES256", keyid: "KEYID12345" });
  return jwt.verify(token, publicKey, { algorithms: ["ES256"] }).iss;
};

describe("normalizeApnsKey", () => {
  it.each([
    ["the file as is", pem],
    ["line breaks turned into spaces", pem.replace(/\n/g, " ")],
    ["line breaks dropped", pem.replace(/\n/g, "")],
    ["line breaks escaped as \\n", pem.replace(/\n/g, "\\n")],
    ["Windows line breaks", pem.replace(/\n/g, "\r\n")],
    ["wrapped in quotes", `"${pem.trim()}"`],
    ["only the base64 body", pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "")],
    ["the whole file base64-encoded", Buffer.from(pem).toString("base64")],
  ])("signs with %s", (_label, raw) => {
    expect(signsWith(raw)).toBe("TEAMID1234");
  });

  it("is reproduced exactly from an intact key", () => {
    expect(normalizeApnsKey(pem)).toBe(pem);
  });

  it("still cannot make a key out of something that is not one", () => {
    expect(() => createPrivateKey(normalizeApnsKey("not a key"))).toThrow();
  });
});
