import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";

// Local, disposable test authenticator. Real registration and assertion verifiers run on the server.
export function testPasskey(port: number, finishPort = port) {
  const origin = `http://127.0.0.1:${port}`;
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const key = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x!, "base64url")], [-3, Buffer.from(y!, "base64url")],
  ]));
  const rawId = randomBytes(32);
  const id = rawId.toString("base64url");
  let counter = 0;
  return async (action: "register" | "signin" | "freeze" | "payout", cookie = "", payout?: unknown) => {
    const post = async (route: string, body: unknown) => {
      const target = route === "finish" ? `http://127.0.0.1:${finishPort}` : origin;
      const res = await fetch(target + "/api/passkey/" + route, {
        method: "POST", headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      assert.equal(res.status, 200, data.error);
      const header = res.headers.getSetCookie().at(-1);
      if (header) cookie = header.split(";")[0];
      return data;
    };
    const { challenge } = await post("options", { action, name: "Northstar", payout });
    const register = action === "register";
    const client = Buffer.from(JSON.stringify({ type: register ? "webauthn.create" : "webauthn.get", challenge, origin }));
    const flags = Buffer.alloc(5);
    flags[0] = register ? 0x45 : 0x05;
    flags.writeUInt32BE(++counter, 1);
    const authData = Buffer.concat([createHash("sha256").update("127.0.0.1").digest(), flags]);
    const extra = register ? {
      attestationObject: Buffer.from(isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, never>>([
        ["fmt", "none"], ["attStmt", new Map<string, never>()],
        ["authData", Buffer.concat([authData, Buffer.alloc(16), Buffer.from([0, rawId.length]), rawId, key])],
      ]))).toString("base64url"),
    } : {
      authenticatorData: authData.toString("base64url"),
      signature: sign("sha256", Buffer.concat([authData, createHash("sha256").update(client).digest()]), privateKey).toString("base64url"),
    };
    const result = await post("finish", { response: {
      id, rawId: id, type: "public-key", clientExtensionResults: {},
      response: { clientDataJSON: client.toString("base64url"), ...extra },
    } });
    return { result, cookie };
  };
}
