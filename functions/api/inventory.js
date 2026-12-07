import { authenticate, getAdmins } from "../auth.js";
export async function onRequest(context) {
    const { request, env } = context;
    const url = new URL(request.url);

    if (request.method === "GET") {
        const { results } = await env.DB.prepare("SELECT * FROM inventory").all();
        return Response.json(results);
    }

    if (request.method === "POST") {
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) return new Response("Invalid JSON", {status:400});
        const { action, id, delta, pin, newItem } = body;

        // Check Admin PIN for modifications
        const auth = await authenticate(request, env, pin);
        if (auth.response) return auth.response;
        const admin = auth.admin;

                if (action === "login") {
            return Response.json({ success: true, name: admin.name, full: admin.full });
        }
        if (action === "adjust") {
            const item = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(id).first();
            if (!item) return new Response("Item not found", { status: 404 });
            
            if (!Number.isSafeInteger(delta) || Math.abs(delta) > 1000) return new Response("Invalid delta", {status:400});
            
            const updated = await env.DB.prepare("UPDATE inventory SET qty = MAX(0, qty + ?) WHERE id = ? RETURNING qty").bind(delta, id).first();
            
            const newQty = updated.qty;
            if (item.qty !== newQty) {
                await logActivity(env, admin.name, "Stock adjusted", `${item.title} (${item.size}): ${item.qty} → ${newQty}`);
            }
            return Response.json({ success: true, newQty });
        }

        if (action === "add") {
            if (!admin.full) return new Response("Forbidden", { status: 403 });
            if (!newItem || !['id','title','category','gender','size'].every(k => typeof newItem[k] === 'string' && newItem[k].trim() && newItem[k].length <= 128) || !Number.isSafeInteger(newItem.qty) || newItem.qty < 0 || newItem.qty > 10000) return new Response('Invalid item', {status:400});
            await env.DB.prepare("INSERT INTO inventory (id, title, category, gender, size, qty) VALUES (?, ?, ?, ?, ?, ?)")
                .bind(newItem.id, newItem.title, newItem.category, newItem.gender, newItem.size, newItem.qty).run();
            await logActivity(env, admin.name, "Inventory item added", `${newItem.title} (${newItem.size})`);
            return Response.json({ success: true });
        }

        if (action === "delete") {
            if (!admin.full) return new Response("Forbidden", { status: 403 });
            const item = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(id).first();
            await env.DB.prepare("DELETE FROM inventory WHERE id = ?").bind(id).run();
            if (item) await logActivity(env, admin.name, "Inventory item deleted", `${item.title} (${item.size})`);
            return Response.json({ success: true });
        }

        if (action === "reset") {
            if (!admin.full) return new Response("Forbidden", { status: 403 });
            await env.DB.prepare("CREATE TABLE IF NOT EXISTS order_returns (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, inv_id TEXT NOT NULL, qty INTEGER NOT NULL, time TEXT NOT NULL, admin_name TEXT NOT NULL)").run();
            await env.DB.batch(["order_returns","order_items","orders","inventory"].map(t => env.DB.prepare("DELETE FROM " + t)));
            await logActivity(env, admin.name, "Reset Database", "All records cleared");
            return Response.json({ success: true });
        }
    }
    return new Response("Method not allowed", { status: 405 });
}

async function logActivity(env, adminName, action, details) {
    const time = new Date().toLocaleString();
    await env.DB.prepare("INSERT INTO activity_log (time, admin_name, action, details) VALUES (?, ?, ?, ?)")
        .bind(time, adminName, action, details).run();
}
