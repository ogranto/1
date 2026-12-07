import { authenticate, getAdmins } from "../auth.js";
export async function onRequest(context) {
    const { request, env } = context;

    // The orders list is no longer public: it can only be fetched by a logged-in admin (see action "list" below).
    if (request.method === "GET") {
        return new Response("Unauthorized", { status: 401 });
    }

    if (request.method === "POST") {
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) return new Response("Invalid JSON", {status:400});
        const { action } = body;
        await ensureGuards(env);

        if (action === "list") {
            const { pin } = body;
            const auth = await authenticate(request, env, pin);
            if (auth.response) return auth.response;

            const { results: orders } = await env.DB.prepare("SELECT * FROM orders ORDER BY timestamp DESC").all();
            const { results: items } = await env.DB.prepare("SELECT * FROM order_items").all();

            await env.DB.prepare("CREATE TABLE IF NOT EXISTS order_returns (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, inv_id TEXT NOT NULL, qty INTEGER NOT NULL, time TEXT NOT NULL, admin_name TEXT NOT NULL)").run();
            const { results: returned } = await env.DB.prepare("SELECT order_id, inv_id, SUM(qty) AS qty FROM order_returns GROUP BY order_id, inv_id").all();

            orders.forEach(o => {
                o.items = items.filter(i => i.order_id === o.id).map(i => {
                    const r = returned.find(x => x.order_id === o.id && x.inv_id === i.inv_id);
                    return { ...i, returned: r ? r.qty : 0 };
                });
            });
            return Response.json(orders);
        }

        if (action === "create") {
            const { cadetName, flight, basket } = body;
            
            if (typeof cadetName !== 'string' || !cadetName.trim() || cadetName.length > 100 || !['A Flight','B Flight','T Flight','Staff'].includes(flight) || !validLines(basket)) return new Response('Invalid reservation', {status:400});
            // Transaction-like check & reserve to prevent double-booking last items
            for (const line of basket) {
                const item = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(line.invId).first();
                if (!item || item.qty < line.qty) {
                    return Response.json({ success: false, error: `Sorry, ${item ? item.title : 'item'} is out of stock.` }, { status: 400 });
                }
            }

            const refCode = 'ATC-' + crypto.randomUUID();
            const timestamp = new Date().toLocaleString();

            const statements = [env.DB.prepare("INSERT INTO orders (id, cadet_name, flight, cadet_id, timestamp, status) VALUES (?, ?, ?, ?, ?, ?)").bind(refCode, cadetName, flight, 'N/A', timestamp, 'Pending')];
            for (const line of basket) {
                statements.push(env.DB.prepare("INSERT INTO order_items (order_id, inv_id, title, category, gender, size, qty) VALUES (?, ?, (SELECT title FROM inventory WHERE id=?), (SELECT category FROM inventory WHERE id=?), (SELECT gender FROM inventory WHERE id=?), (SELECT size FROM inventory WHERE id=?), ?)").bind(refCode,line.invId,line.invId,line.invId,line.invId,line.invId,line.qty));
                statements.push(env.DB.prepare("UPDATE inventory SET qty = qty - ? WHERE id = ?").bind(line.qty,line.invId));
            }
            await env.DB.batch(statements);

            return Response.json({ success: true, refCode });
        }

        if (action === "returnItems") {
    const { orderId, pin, returns } = body;
    const auth = await authenticate(request, env, pin);
        if (auth.response) return auth.response;
        const admin = auth.admin;

    const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first();
    if (!order) return new Response("Order not found", { status: 404 });
    if (order.status !== 'Fulfilled') {
        return Response.json({ success: false, error: "Only issued orders can have items returned." }, { status: 400 });
    }

    await env.DB.prepare("CREATE TABLE IF NOT EXISTS order_returns (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, inv_id TEXT NOT NULL, qty INTEGER NOT NULL, time TEXT NOT NULL, admin_name TEXT NOT NULL)").run();
    const { results: items } = await env.DB.prepare("SELECT * FROM order_items WHERE order_id = ?").bind(orderId).all();
    const { results: done } = await env.DB.prepare("SELECT inv_id, SUM(qty) AS qty FROM order_returns WHERE order_id = ? GROUP BY inv_id").bind(orderId).all();

    // Check everything first, then save
    if (!validLines(returns)) return new Response("Invalid returns", {status:400});
    const valid = [];
    for (const r of (returns || [])) {
        const line = items.find(i => i.inv_id === r.invId);
        const qty = r.qty;
        if (!line || !(qty > 0)) continue;
        const already = (done.find(d => d.inv_id === r.invId) || { qty: 0 }).qty;
        if (qty > line.qty - already) {
            return Response.json({ success: false, error: `Too many ${line.title} marked as returned.` }, { status: 400 });
        }
        valid.push({ line, qty });
    }
    if (valid.length === 0) {
        return Response.json({ success: false, error: "Nothing selected to return." }, { status: 400 });
    }

    const time = new Date().toLocaleString();
    const statements = [];
    for (const { line, qty } of valid) {
        statements.push(env.DB.prepare("INSERT INTO order_returns (order_id, inv_id, qty, time, admin_name) VALUES (?, ?, ?, ?, ?)")
            .bind(orderId, line.inv_id, qty, time, admin.name));
        statements.push(env.DB.prepare("UPDATE inventory SET qty = qty + ? WHERE id = ?").bind(qty, line.inv_id));
    }

    await env.DB.batch(statements);
    const summary = valid.map(v => `${v.qty} × ${v.line.title} (${v.line.size})`).join(', ');
    await logActivity(env, admin.name, "Items returned", `${orderId} (${order.cadet_name}): ${summary}`);
    return Response.json({ success: true });
}
        if (action === "updateStatus") {
            const { orderId, newStatus, pin } = body;
            const auth = await authenticate(request, env, pin);
        if (auth.response) return auth.response;
        const admin = auth.admin;

            const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first();
            if (!order) return new Response("Order not found", { status: 404 });

            if (!['Pending','Ready'].includes(order.status) || !['Ready','Fulfilled','Cancelled'].includes(newStatus)) return new Response('Invalid status transition', {status:409});
            await env.DB.prepare("UPDATE orders SET status = ? WHERE id = ? AND status IN ('Pending','Ready')").bind(newStatus, orderId).run();
            await logActivity(env, admin.name, "Order status changed", `${orderId} (${order.cadet_name}): ${order.status} → ${newStatus}`);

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

function validLines(lines) { return Array.isArray(lines) && lines.length > 0 && lines.length <= 50 && lines.every(l => l && typeof l.invId === "string" && l.invId.length <= 128 && Number.isSafeInteger(l.qty) && l.qty > 0 && l.qty <= 100) && new Set(lines.map(l => l.invId)).size === lines.length; }

async function ensureGuards(env) {
 await env.DB.batch([
 env.DB.prepare("CREATE TABLE IF NOT EXISTS order_returns (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, inv_id TEXT NOT NULL, qty INTEGER NOT NULL, time TEXT NOT NULL, admin_name TEXT NOT NULL)"),
 env.DB.prepare("CREATE TRIGGER IF NOT EXISTS guard_order_line BEFORE INSERT ON order_items WHEN NEW.qty <= 0 OR NOT EXISTS (SELECT 1 FROM inventory WHERE id=NEW.inv_id AND qty>=NEW.qty) BEGIN SELECT RAISE(ABORT,'Insufficient stock'); END"),
 env.DB.prepare("CREATE TRIGGER IF NOT EXISTS guard_stock BEFORE UPDATE OF qty ON inventory WHEN NEW.qty < 0 BEGIN SELECT RAISE(ABORT,'Insufficient stock'); END"),
 env.DB.prepare("CREATE TRIGGER IF NOT EXISTS guard_return BEFORE INSERT ON order_returns WHEN NEW.qty <= 0 OR NOT EXISTS (SELECT 1 FROM orders WHERE id=NEW.order_id AND status='Fulfilled') OR NEW.qty + COALESCE((SELECT SUM(qty) FROM order_returns WHERE order_id=NEW.order_id AND inv_id=NEW.inv_id),0) > COALESCE((SELECT SUM(qty) FROM order_items WHERE order_id=NEW.order_id AND inv_id=NEW.inv_id),0) BEGIN SELECT RAISE(ABORT,'Invalid return'); END"),
 env.DB.prepare("CREATE TRIGGER IF NOT EXISTS restore_cancelled AFTER UPDATE OF status ON orders WHEN NEW.status='Cancelled' AND OLD.status IN ('Pending','Ready') BEGIN UPDATE inventory SET qty=qty+COALESCE((SELECT SUM(qty) FROM order_items WHERE order_id=NEW.id AND inv_id=inventory.id),0) WHERE id IN (SELECT inv_id FROM order_items WHERE order_id=NEW.id); END")]);
}
