/**
 * A.S Aadhaar Desk — D1-native authentication primitives.
 *
 * This endpoint deliberately handles authentication only. It does not proxy
 * to Apps Script and does not return application datasets. The application
 * data API must call the same session verifier before serving any collection.
 *
 * Required Cloudflare secrets/bindings:
 *   DB, AUTH_LOOKUP_SECRET (32+ chars), DATA_ENCRYPTION_KEY (existing D1 key)
 *   ADMIN_BOOTSTRAP_SECRET (one-time bootstrap), ADMIN_MOBILE_NUMBER
 *
 * Actions: login, me, logout, bootstrapAdmin, setStaffPin.
 * Never log request bodies, PINs, session tokens, or credential verifiers.
 */
const SESSION_HOURS = 12;
// Cloudflare deployed WebCrypto PBKDF2 ceiling; retain per-record iteration counts.
const PIN_ITERATIONS = 100000;
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MINUTES = 15;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    }
  });
}
function hex(bytes) { return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join(""); }
function b64(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
function fromB64(s) {
  const raw = atob(s);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function equal(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function sha256(value) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}
async function hmac(secret, value) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}
async function pinVerifier(pin, salt, iterations) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: fromB64(salt), iterations, hash: "SHA-256" }, material, 256);
  return b64(bits);
}
function validPin(pin) { return typeof pin === "string" && /^[0-9]{4}$/.test(pin); }
function mobile(value) { return String(value || "").replace(/\D/g, "").slice(-10); }
export async function decryptPayload(env, payloadJson) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(env.DATA_ENCRYPTION_KEY)));
  const key = await crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["decrypt"]);
  const envelope = JSON.parse(payloadJson);
  if (!envelope || envelope._encryption !== "A256GCM") throw new Error("Invalid encrypted record.");
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(envelope.iv) }, key, fromB64(envelope.ciphertext));
  return JSON.parse(new TextDecoder().decode(clear));
}
export async function getStaff(env, accountId) {
  const row = await env.DB.prepare("SELECT payload_json FROM app_records WHERE collection='staff' AND record_id=? LIMIT 1").bind(accountId).first();
  if (!row) return null;
  const staff = await decryptPayload(env, row.payload_json);
  const role = ["OPERATOR", "SUPERVISOR"].includes(String(staff.role || "STAFF").toUpperCase()) ? "STAFF" : String(staff.role || "STAFF").toUpperCase();
  if (role !== "STAFF" || String(staff.status || "").toLowerCase() !== "active") return null;
  return { id: String(staff.id || accountId), customId: String(staff.customId || ""), name: String(staff.name || ""), mobileNumber: mobile(staff.mobileNumber || staff.id), role: "STAFF", status: "Active", bankName: String(staff.bankName || staff.bank || ""), branchName: String(staff.branchName || staff.branch || "") };
}
export async function sessionFor(request, env) {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") || "";
  if (!/^[A-Za-z0-9_-]{40,160}$/.test(token)) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare("SELECT token_hash,mobile_number,staff_id,role,expires_at FROM app_sessions WHERE token_hash=? AND expires_at>datetime('now')").bind(tokenHash).first();
  if (!row) return null;
  let profile;
  if (row.role === "ADMIN") profile = { id: row.staff_id || "ADMIN", name: "ADMIN", mobileNumber: row.mobile_number, role: "ADMIN", status: "Active" };
  else profile = await getStaff(env, row.staff_id);
  if (!profile) {
    await env.DB.prepare("DELETE FROM app_sessions WHERE token_hash=?").bind(tokenHash).run();
    return null;
  }
  await env.DB.prepare("UPDATE app_sessions SET last_seen_at=datetime('now') WHERE token_hash=?").bind(tokenHash).run();
  return { tokenHash, profile };
}
async function createCredential(env, role, accountId, pin, createdBy = null) {
  if (!validPin(pin)) throw new Error("PIN must contain exactly four digits.");
  const lookup = await hmac(String(env.AUTH_LOOKUP_SECRET), "AS-DESK-PIN:" + pin);
  const digestOwner = await env.DB.prepare("SELECT credential_id,role,account_id FROM app_auth_credentials WHERE lookup_digest=? LIMIT 1").bind(lookup).first();
  if (digestOwner && (digestOwner.role !== role || digestOwner.account_id !== accountId)) {
    throw new Error("This PIN is already assigned to another account.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const saltText = b64(salt);
  const verifier = await pinVerifier(pin, saltText, PIN_ITERATIONS);
  const existing = await env.DB.prepare("SELECT credential_id FROM app_auth_credentials WHERE role=? AND account_id=? LIMIT 1").bind(role, accountId).first();
  if (existing) {
    await env.DB.prepare("UPDATE app_auth_credentials SET lookup_digest=?,pin_salt=?,pin_verifier=?,kdf_iterations=?,is_active=1,updated_at=datetime('now'),created_by=? WHERE credential_id=?")
      .bind(lookup, saltText, verifier, PIN_ITERATIONS, createdBy, existing.credential_id).run();
    return existing.credential_id;
  }
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO app_auth_credentials(credential_id,account_id,role,lookup_digest,pin_salt,pin_verifier,kdf_iterations,is_active,created_by) VALUES(?,?,?,?,?,?,?,1,?)")
    .bind(id, accountId, role, lookup, saltText, verifier, PIN_ITERATIONS, createdBy).run();
  return id;
}
async function attemptAllowed(env, request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = await hmac(String(env.AUTH_LOOKUP_SECRET), "LOGIN-IP:" + ip);
  const row = await env.DB.prepare("SELECT attempt_count,window_started_at,blocked_until FROM app_auth_login_attempts WHERE attempt_key=?").bind(key).first();
  if (row?.blocked_until && new Date(row.blocked_until + "Z").getTime() > Date.now()) return { allowed: false, key };
  if (row && Date.now() - new Date(row.window_started_at + "Z").getTime() < ATTEMPT_WINDOW_MINUTES * 60000 && Number(row.attempt_count) >= MAX_ATTEMPTS) return { allowed: false, key };
  return { allowed: true, key };
}
async function recordFailure(env, key) {
  await env.DB.prepare(`INSERT INTO app_auth_login_attempts(attempt_key,attempt_count,window_started_at,blocked_until,updated_at)
    VALUES(?,1,datetime('now'),NULL,datetime('now'))
    ON CONFLICT(attempt_key) DO UPDATE SET
      attempt_count=CASE WHEN (julianday('now')-julianday(window_started_at))*1440>=? THEN 1 ELSE attempt_count+1 END,
      window_started_at=CASE WHEN (julianday('now')-julianday(window_started_at))*1440>=? THEN datetime('now') ELSE window_started_at END,
      blocked_until=CASE WHEN (julianday('now')-julianday(window_started_at))*1440>=? THEN NULL WHEN attempt_count+1>=? THEN datetime('now','+15 minutes') ELSE blocked_until END,
      updated_at=datetime('now')`).bind(key, ATTEMPT_WINDOW_MINUTES, ATTEMPT_WINDOW_MINUTES, ATTEMPT_WINDOW_MINUTES, MAX_ATTEMPTS).run();
}
async function recordSuccess(env, key) {
  await env.DB.prepare("DELETE FROM app_auth_login_attempts WHERE attempt_key=?").bind(key).run();
}
async function logLoginFailure(env, request, reason) {
  await env.DB.prepare("INSERT INTO app_audit_log(actor_staff_id,actor_role,action,details_json) VALUES(?,?,?,?)")
    .bind(null, null, "LOGIN_FAILED", JSON.stringify({
      reason: String(reason || "Invalid PIN").slice(0, 120),
      userAgent: String(request.headers.get("User-Agent") || "").slice(0, 300)
    })).run();
}

export async function onRequestPost({ request, env }) {
  if (!env?.DB || !env.AUTH_LOOKUP_SECRET || String(env.AUTH_LOOKUP_SECRET).length < 32 || !env.DATA_ENCRYPTION_KEY) {
    return json({ success: false, message: "D1 authentication is not configured: " + [!env?.DB ? "DB binding missing" : "", !env?.AUTH_LOOKUP_SECRET ? "AUTH_LOOKUP_SECRET missing" : String(env.AUTH_LOOKUP_SECRET).length < 32 ? "AUTH_LOOKUP_SECRET too short" : "", !env?.DATA_ENCRYPTION_KEY ? "DATA_ENCRYPTION_KEY missing" : ""].filter(Boolean).join("; ") }, 503);
  }
  let body;
  try { body = await request.json(); } catch (_) { return json({ success: false, message: "Invalid JSON." }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ success: false, message: "Invalid request." }, 400);
  const action = String(body.action || "");

  try {
    if (action === "login") {
      const pin = body.pin;
      if (!validPin(pin)) { await logLoginFailure(env, request, "Invalid PIN format"); return json({ success: false, message: "Enter your 4-digit PIN." }, 400); }
      const attempt = await attemptAllowed(env, request);
      if (!attempt.allowed) { await logLoginFailure(env, request, "Rate limited"); return json({ success: false, message: "Too many attempts. Try again in 15 minutes." }, 429); }
      const lookup = await hmac(String(env.AUTH_LOOKUP_SECRET), "AS-DESK-PIN:" + pin);
      const credential = await env.DB.prepare("SELECT credential_id,account_id,role,pin_salt,pin_verifier,kdf_iterations FROM app_auth_credentials WHERE lookup_digest=? AND is_active=1 LIMIT 1").bind(lookup).first();
      if (!credential) {
        await recordFailure(env, attempt.key);
        await logLoginFailure(env, request, "Invalid PIN or inactive account");
        return json({ success: false, message: "PIN is incorrect or the account is inactive." }, 401);
      }
      const candidate = await pinVerifier(pin, credential.pin_salt, Number(credential.kdf_iterations));
      if (!equal(candidate, credential.pin_verifier)) {
        await recordFailure(env, attempt.key);
        await logLoginFailure(env, request, "Invalid PIN or inactive account");
        return json({ success: false, message: "PIN is incorrect or the account is inactive." }, 401);
      }
      let profile;
      if (credential.role === "ADMIN") {
        profile = { id: credential.account_id, name: "ADMIN", mobileNumber: mobile(env.ADMIN_MOBILE_NUMBER || credential.account_id), role: "ADMIN", status: "Active" };
      } else if (credential.role === "STAFF") {
        profile = await getStaff(env, credential.account_id);
      }
      if (!profile) {
        await recordFailure(env, attempt.key);
        await logLoginFailure(env, request, "Inactive account");
        return json({ success: false, message: "PIN is incorrect or the account is inactive." }, 401);
      }
      const token = b64(crypto.getRandomValues(new Uint8Array(48))).replace(/=+$/g, "").replace(/\+/g, "-").replace(/\//g, "_");
      const tokenHash = await sha256(token);
      const expires = new Date(Date.now() + SESSION_HOURS * 3600000).toISOString().replace("T", " ").replace("Z", "");
      await env.DB.prepare("INSERT INTO app_sessions(token_hash,mobile_number,staff_id,role,expires_at,last_seen_at) VALUES(?,?,?,?,?,datetime('now'))")
        .bind(tokenHash, profile.mobileNumber || profile.id, credential.role === "ADMIN" ? "ADMIN" : profile.id, credential.role, expires).run();
      await recordSuccess(env, attempt.key);
      await env.DB.prepare("INSERT INTO app_audit_log(actor_staff_id,actor_role,action,details_json) VALUES(?,?,?,?)")
        .bind(profile.id, credential.role, "LOGIN_SUCCESS", JSON.stringify({ staffId: profile.customId || profile.id, staffName: profile.name || (credential.role === "ADMIN" ? "ADMIN" : ""), mobileNumber: profile.mobileNumber, userAgent: String(request.headers.get("User-Agent") || "").slice(0, 300) })).run();
      // Telegram delivery is best-effort: a notification failure must never block login.
      try {
        const { notifyTelegram } = await import("./telegram-notify.js");
        await notifyTelegram(env, "LOGIN SUCCESS", [
          "Staff: " + String(profile.name || (credential.role === "ADMIN" ? "ADMIN" : "Unknown")),
          "Staff ID: " + String(profile.customId || profile.id || ""),
          "Role: " + String(credential.role || ""),
          "Bank: " + String(profile.bankName || ""),
          "Branch: " + String(profile.branchName || "")
        ]);
      } catch (_) { /* Login remains successful even when Telegram is unavailable. */ }
      return json({ success: true, sessionToken: token, profile, expiresAt: expires });
    }

    if (action === "bootstrapAdmin") {
      if (!env.ADMIN_BOOTSTRAP_SECRET || !equal(String(body.bootstrapSecret || ""), String(env.ADMIN_BOOTSTRAP_SECRET))) return json({ success: false, message: "Unauthorized." }, 401);
      const existing = await env.DB.prepare("SELECT credential_id FROM app_auth_credentials WHERE role='ADMIN' AND is_active=1 LIMIT 1").first();
      if (existing) return json({ success: false, message: "Admin is already configured." }, 409);
      const adminMobile = mobile(env.ADMIN_MOBILE_NUMBER);
      if (adminMobile.length !== 10) return json({ success: false, message: "ADMIN_MOBILE_NUMBER must be configured as a 10-digit number." }, 503);
      let id;
      try {
        id = await createCredential(env, "ADMIN", adminMobile, body.pin);
      } catch (error) {
        const m = String(error?.message || "");
        if (m.includes("PIN")) throw error;
        const category = /iteration|PBKDF2|deriveBits/i.test(m) ? "PBKDF2 runtime limit" : /D1|SQL|constraint|bind/i.test(m) ? "D1 credential query failure" : "credential creation runtime failure";
        return json({success:false,message:"Admin setup failed: " + category},503);
      }
      return json({ success: true, message: "Admin PIN configured. Remove ADMIN_BOOTSTRAP_SECRET from deployment secrets now.", credentialId: id });
    }

    if (action === "me") {
      const session = await sessionFor(request, env);
      return session ? json({ success: true, profile: session.profile }) : json({ success: false, message: "Session expired. Please log in again." }, 401);
    }
    if (action === "logout") {
      const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") || "";
      if (token) await env.DB.prepare("DELETE FROM app_sessions WHERE token_hash=?").bind(await sha256(token)).run();
      return json({ success: true });
    }
    if (action === "setStaffPin") {
      const session = await sessionFor(request, env);
      if (!session || session.profile.role !== "ADMIN") return json({ success: false, message: "Admin access required." }, 403);
      const staffId = String(body.staffId || "").trim();
      if (!staffId || staffId.length > 200) return json({ success: false, message: "Invalid Staff ID." }, 400);
      const staff = await getStaff(env, staffId);
      if (!staff) return json({ success: false, message: "Active Staff account not found." }, 404);
      await createCredential(env, "STAFF", staffId, body.pin, session.profile.id);
      await env.DB.prepare("DELETE FROM app_sessions WHERE role='STAFF' AND staff_id=?").bind(staffId).run();
      await env.DB.prepare("INSERT INTO app_audit_log(actor_staff_id,actor_role,action,collection,record_id) VALUES(?,?,?,?,?)")
        .bind(session.profile.id, "ADMIN", "STAFF_PIN_RESET", "staff", staffId).run();
      return json({ success: true, message: "Staff PIN updated. Their previous sessions were revoked." });
    }
    return json({ success: false, message: "Unsupported authentication action." }, 400);
  } catch (error) {
    const message = String(error?.message || "");
    if (message.includes("PIN") || message.includes("already assigned")) return json({ success: false, message }, 400);
    return json({ success: false, message: "Authentication service error. No credentials were returned." }, 503);
  }
}
export async function onRequestGet() {
  return json({ success: true, service: "A.S Aadhaar Desk D1 Authentication", method: "POST only" });
}
