import { authenticate, getAdmins, hashPin, matchesPin } from "../auth.js";
export async function onRequest(context) {
    const { request, env } = context;
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) return new Response("Invalid JSON", {status:400});
    const { action, pin, newPin } = body;

    const auth = await authenticate(request, env, pin);
        if (auth.response) return auth.response;
        const admin = auth.admin;

    if (action === "login") {
        return Response.json({ success: true, name: admin.name, full: admin.full });
    }

    if (action === "changePin") {
        if (!/^\d{4,8}$/.test(String(newPin || ""))) {
            return Response.json({ success: false, error: "PIN must be 4 to 8 digits." }, { status: 400 });
        }
        const admins = await getAdmins(env);
        if ((await Promise.all(admins.map(a => a.key !== admin.key && matchesPin(a.pin, String(newPin))))).some(Boolean)) {
            return Response.json({ success: false, error: "That PIN is already in use. Choose a different one." }, { status: 400 });
        }
        await env.DB.prepare("INSERT INTO admin_pins (admin_key, pin) VALUES (?, ?) ON CONFLICT(admin_key) DO UPDATE SET pin = excluded.pin")
            .bind(admin.key, await hashPin(String(newPin))).run();
        await logActivity(env, admin.name, "PIN changed", "Changed their own PIN");
        return Response.json({ success: true });
    }

    return new Response("Unknown action", { status: 400 });
}

async function logActivity(env, adminName, action, details) {
    const time = new Date().toLocaleString();
    await env.DB.prepare("INSERT INTO activity_log (time, admin_name, action, details) VALUES (?, ?, ?, ?)")
        .bind(time, adminName, action, details).run();
}
