import test from "node:test";
import assert from "node:assert/strict";
import { validateCorsOrigins, validateProductionConfig } from "./config";

test("production defaults the MongoDB database and requires an application origin", () => {
  const previous = { ...process.env };
  process.env = { ...previous, NODE_ENV: "production", DEPLOYMENT_ENV: "production", MONGO_URI: "mongodb://127.0.0.1/test", AUTH_SESSION_SECRET: "x".repeat(32), MEDIA_STREAM_SECRET: "y".repeat(32), AUTH_OWNER_EMAIL: "owner@example.com", AUTH_OWNER_PASSWORD_HASH: "$2a$10$test", PORT: "8080" };
  delete process.env.MONGO_DB_NAME;
  delete process.env.PUBLIC_APP_URL;
  assert.throws(() => validateProductionConfig(), /PUBLIC_APP_URL/);
  assert.equal(process.env.MONGO_DB_NAME, "movi4u");
  process.env.MONGO_DB_NAME = "movi4u_staging";
  assert.throws(() => validateProductionConfig(), /PUBLIC_APP_URL/);
  process.env = previous;
});

test("CORS origins are exact, valid, and support multiples", () => {
  assert.deepEqual(validateCorsOrigins("https://a.example,https://b.example", "production"), ["https://a.example", "https://b.example"]);
  assert.throws(() => validateCorsOrigins(undefined, "production"), /required/);
  assert.throws(() => validateCorsOrigins("ftp://a.example", "production"), /HTTP/);
  assert.throws(() => validateCorsOrigins("https://a.example/path", "production"), /origins without paths/);
  assert.throws(() => validateCorsOrigins("http://localhost:8080", "production"), /HTTPS/);
});

test("development CORS behavior permits explicitly configured local origins", () => {
  assert.deepEqual(validateCorsOrigins("http://localhost:8080", "development"), ["http://localhost:8080"]);
});

test("production derives PUBLIC_APP_URL from Render external URL", () => {
  const previous = { ...process.env };
  process.env = {
    ...previous,
    NODE_ENV: "production",
    DEPLOYMENT_ENV: "production",
    RENDER_EXTERNAL_URL: "https://movi4u-test.onrender.com",
    MONGO_URI: "mongodb://127.0.0.1/test",
    MONGO_DB_NAME: "movi4u_test",
    AUTH_SESSION_SECRET: "x".repeat(32),
    MEDIA_STREAM_SECRET: "y".repeat(32),
    AUTH_OWNER_EMAIL: "owner@example.com",
    AUTH_OWNER_PASSWORD_HASH: "$2a$10$test",
    PORT: "10000",
  };
  delete process.env.PUBLIC_APP_URL;
  assert.doesNotThrow(() => validateProductionConfig());
  assert.equal(process.env.PUBLIC_APP_URL, "https://movi4u-test.onrender.com");
  process.env = previous;
});
