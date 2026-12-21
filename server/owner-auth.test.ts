import assert from "node:assert/strict";
import test from "node:test";
import { identityIsConfiguredOwner, ownerIdentityConfigured } from "./owner-auth.js";

test("owner identity is unconfigured when email and user id are unset", () => {
  delete process.env.PAY4ALL_OWNER_EMAIL;
  delete process.env.PAY4ALL_OWNER_USER_ID;
  assert.equal(ownerIdentityConfigured(), false);
  assert.equal(
    identityIsConfiguredOwner({
      verified: true,
      kind: "person",
      email: "owner@example.com",
      emailVerified: true,
      userId: 42,
    }),
    false
  );
});

test("configured owner email matches a verified person", () => {
  process.env.PAY4ALL_OWNER_EMAIL = "Owner@Example.com";
  delete process.env.PAY4ALL_OWNER_USER_ID;
  assert.equal(
    identityIsConfiguredOwner({
      verified: true,
      kind: "person",
      email: "owner@example.com",
      emailVerified: true,
      userId: 7,
    }),
    true
  );
});

test("configured owner user id matches a verified person", () => {
  delete process.env.PAY4ALL_OWNER_EMAIL;
  process.env.PAY4ALL_OWNER_USER_ID = "99";
  assert.equal(
    identityIsConfiguredOwner({
      verified: true,
      kind: "person",
      email: "",
      emailVerified: false,
      userId: 99,
    }),
    true
  );
});

test("invited teammates and unverified callers are not the owner", () => {
  process.env.PAY4ALL_OWNER_EMAIL = "owner@example.com";
  process.env.PAY4ALL_OWNER_USER_ID = "99";
  assert.equal(
    identityIsConfiguredOwner({
      verified: true,
      kind: "person",
      email: "teammate@example.com",
      emailVerified: true,
      userId: 12,
    }),
    false
  );
  assert.equal(
    identityIsConfiguredOwner({
      verified: false,
      kind: "person",
      email: "owner@example.com",
      emailVerified: true,
      userId: 99,
    }),
    false
  );
  assert.equal(
    identityIsConfiguredOwner({
      verified: true,
      kind: "key",
      email: "",
      emailVerified: false,
      userId: 99,
    }),
    false
  );
});
