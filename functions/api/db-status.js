/**
 * A.S Aadhaar Desk — D1 schema verification endpoint.
 * Read-only. It never returns application records or credentials.
 */
export async function onRequestGet({ env }) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  };
  if (!env || !env.DB) {
    return new Response(JSON.stringify({ success: false, message: "D1 binding DB is unavailable." }), { status: 503, headers });
  }
  try {
    const result = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('app_state','sync_queue','sync_logs','migration_logs','app_records','app_sessions','app_login_attempts','app_audit_log','app_migration_state','app_auth_credentials','app_auth_login_attempts') ORDER BY name"
    ).all();
    return new Response(JSON.stringify({
      success: true,
      database: "connected",
      schema: result.results.map(row => row.name),
      requiredForNextStep: ["app_records","app_sessions","app_login_attempts","app_audit_log","app_migration_state","app_auth_credentials","app_auth_login_attempts"]
    }), { status: 200, headers });
  } catch (_error) {
    return new Response(JSON.stringify({ success: false, message: "Could not inspect D1 schema." }), { status: 503, headers });
  }
}
