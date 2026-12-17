
import {
  createHmac,
  timingSafeEqual,
  createHash
} from "node:crypto";

const COOKIE_NAME = "nori_session";
const SESSION_DURATION = 7 * 24 * 60 * 60;

function getSecret() {
  return process.env.NORI_SESSION_SECRET;
}

function createSignature(payload) {
  return createHmac("sha256", getSecret())
    .update(payload)
    .digest("base64url");
}

function readCookie(req) {
  const cookies = req.headers.cookie || "";

  const entry = cookies
    .split(";")
    .map(item => item.trim())
    .find(item => item.startsWith(COOKIE_NAME + "="));

  return entry
    ? decodeURIComponent(entry.substring(COOKIE_NAME.length + 1))
    : null;
}

export function isAuthenticated(req) {
  const secret = getSecret();

  if (!secret || secret.length < 32) return false;

  try {
    const token = readCookie(req);
    if (!token) return false;

    const parts = token.split(".");
    if (parts.length !== 2) return false;

    const [payload, signature] = parts;
    const expected = createSignature(payload);

    const actualBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expected);

    if (
      actualBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(actualBuffer, expectedBuffer)
    ) return false;

    const session = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );

    return (
      session &&
      typeof session.exp === "number" &&
      session.exp > Math.floor(Date.now() / 1000)
    );
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  const password = process.env.NORI_PASSWORD;
  const secret = getSecret();

  if (!password || !secret || secret.length < 32) {
    return res.status(500).json({
      error: "A belépési rendszer nincs megfelelően beállítva."
    });
  }

  if (req.method === "GET") {
    return res.status(200).json({
      authenticated: isAuthenticated(req)
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Nem támogatott kérés."
    });
  }

  const { action, password: enteredPassword } = req.body || {};

  if (action === "logout") {
    res.setHeader(
      "Set-Cookie",
      `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`
    );

    return res.status(200).json({ success: true });
  }

  if (action !== "login") {
    return res.status(400).json({
      error: "Ismeretlen művelet."
    });
  }

  if (typeof enteredPassword !== "string") {
    return res.status(400).json({
      error: "Add meg a jelszót."
    });
  }

  const expectedHash = createHash("sha256")
    .update(password)
    .digest();

  const enteredHash = createHash("sha256")
    .update(enteredPassword)
    .digest();

  if (!timingSafeEqual(expectedHash, enteredHash)) {
    return res.status(401).json({
      error: "Hibás jelszó."
    });
  }

  const payload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + SESSION_DURATION
    })
  ).toString("base64url");

  const signature = createSignature(payload);
  const token = `${payload}.${signature}`;

  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_DURATION}`
  );

  return res.status(200).json({ success: true });
}
