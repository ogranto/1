import { authenticate, getAdmins } from "../auth.js";
export async function onRequest(context) {
    const { request, env } = context;
    // The activity log is no longer public: only the Full Admin can fetch it, and only with their PIN.
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    const body = await request.json().catch(() => ({}));
    const auth = await authenticate(request, env, body.pin);
    if (auth.response) return auth.response;
    if (!auth.admin.full) return new Response("Forbidden", { status: 403 });

    const { results } = await env.DB.prepare("SELECT * FROM activity_log ORDER BY id DESC").all();
    return Response.json(results);
}

