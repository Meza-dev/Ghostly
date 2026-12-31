// Second exam app, on purpose unlike the playground: English, pages built on the server, no data-testid,
// native confirm(), paginated table, cards instead of a table, and forms on their own page.
import { createServer, type IncomingMessage } from "node:http";

type Product = { id: number; name: string; sku: string; category: string; price: number; stock: number; notes: string; active: boolean };
type Supplier = { id: number; name: string; email: string; phone: string };
type Order = { id: number; productId: number; quantity: number; priority: string; status: string };
export type StockroomBug = "notSaved" | "saveCrashes" | "stockNotReduced" | "notesLostOnEdit" | "notesLostOnCreate" | "deletesNeighbour" | "priceRounded" | "savedTwice";
export type Post = [path: string, body: Record<string, string>];

const PAGE = 5;
const categories = ["Tools", "Paint", "Garden", "Lighting"];
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (n: number) => `$${n.toFixed(2)}`;

function seed() {
  const p = (id: number, name: string, category: string, price: number, stock: number, notes = "", active = true): Product =>
    ({ id, name, sku: `SKU-${100 + id}`, category, price, stock, notes, active });
  return {
    products: [
      p(1, "Claw Hammer", "Tools", 14.5, 40, "Fibreglass handle"), p(2, "Tape Measure", "Tools", 6.25, 120), p(3, "White Paint 4L", "Paint", 32, 18, "Matte finish"),
      p(4, "Paint Roller", "Paint", 7.8, 55), p(5, "Garden Hose", "Garden", 24.9, 22), p(6, "Pruning Shears", "Garden", 18.4, 31, "Keep away from children"),
      p(7, "LED Bulb", "Lighting", 3.6, 300), p(8, "Desk Lamp", "Lighting", 27, 12), p(9, "Screwdriver Set", "Tools", 21.75, 45), p(10, "Wood Stain", "Paint", 15.2, 27),
      p(11, "Watering Can", "Garden", 11, 38), p(12, "Floor Lamp", "Lighting", 64, 5, "", false),
    ],
    suppliers: [
      { id: 1, name: "Northwind Tools", email: "sales@northwind.test", phone: "555-0101" }, { id: 2, name: "Bright Lights Co", email: "hello@bright.test", phone: "555-0102" },
      { id: 3, name: "Green Fields", email: "orders@greenfields.test", phone: "555-0103" },
    ] as Supplier[],
    orders: [{ id: 1, productId: 7, quantity: 50, priority: "Normal", status: "Pending" }, { id: 2, productId: 1, quantity: 10, priority: "Urgent", status: "Received" }] as Order[],
  };
}

const body = (req: IncomingMessage) => new Promise<URLSearchParams>((ok) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => ok(new URLSearchParams(s))); });

export async function startStockroom(opts: { bug?: StockroomBug; slow?: boolean } = {}) {
  const db = seed();
  const next = { product: 13, supplier: 4, order: 3 };
  const { bug } = opts;

  const layout = (title: string, html: string, flash?: string | null) => `<!doctype html><html lang="en"><head><title>${title} - Stockroom</title><style>
body{font:15px system-ui;margin:0;background:#f6f6f4}header{background:#234;color:#fff;padding:10px 24px;display:flex;gap:18px}header a,header button{color:#fff}main{padding:24px;max-width:960px}
table{border-collapse:collapse;width:100%;background:#fff}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}.flash{background:#dfd;padding:10px;margin-bottom:14px}.error{background:#fdd;padding:10px;margin-bottom:14px}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.card{background:#fff;border:1px solid #ddd;padding:12px}label{display:block;margin:10px 0 3px}form.inline{display:inline}</style></head><body>
<header><strong>Stockroom</strong><a href="/products">Products</a><a href="/suppliers">Suppliers</a><a href="/orders">Orders</a><form class="inline" method="post" action="/logout"><button>Sign out</button></form></header>
<main><h1>${title}</h1>${flash ? `<div class="flash">${esc(flash)}</div>` : ""}${html}</main></body></html>`;

  const productForm = (p: Partial<Product>, action: string, error?: string) => `${error ? `<div class="error">${esc(error)}</div>` : ""}<form method="post" action="${action}">
<label for="f1">Name</label><input id="f1" name="name" value="${esc(p.name ?? "")}"><label for="f2">SKU</label><input id="f2" name="sku" value="${esc(p.sku ?? "")}">
<label for="f3">Category</label><select id="f3" name="category"><option value="">Choose one</option>${categories.map((c) => `<option${c === p.category ? " selected" : ""}>${c}</option>`).join("")}</select>
<label for="f4">Unit price</label><input id="f4" name="price" type="number" step="0.01" value="${p.price ?? ""}"><label for="f5">In stock</label><input id="f5" name="stock" type="number" value="${p.stock ?? ""}">
<label for="f6">Notes</label><textarea id="f6" name="notes" rows="3">${esc(p.notes ?? "")}</textarea><label><input type="checkbox" name="active"${p.active === false ? "" : " checked"}> Available for sale</label>
<p><button>Save product</button> <a href="/products">Cancel</a></p></form>`;

  const readProduct = (f: URLSearchParams) => ({
    name: (f.get("name") ?? "").trim(), sku: (f.get("sku") ?? "").trim(), category: f.get("category") ?? "", price: Number(f.get("price")) || 0,
    stock: Number(f.get("stock")) || 0, notes: (f.get("notes") ?? "").trim(), active: f.has("active"),
  });
  const invalid = (p: { name: string; sku: string; category: string }) => (!p.name || !p.sku || !p.category ? "Name, SKU and category are required." : undefined);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const path = url.pathname;
    const flash = url.searchParams.get("done");
    const send = (html: string, status = 200) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }); res.end(html); };
    const go = (to: string, headers: Record<string, string> = {}) => { res.writeHead(303, { location: to, ...headers }); res.end(); };
    if (opts.slow) await new Promise((r) => setTimeout(r, 1500));
    const form = req.method === "POST" ? await body(req) : new URLSearchParams();
    if (path === "/favicon.ico") return void res.writeHead(204).end();
    if (path === "/login") {
      if (req.method === "POST" && form.get("email") && form.get("password")) return go("/products", { "set-cookie": "session=1; Path=/" });
      return send(`<!doctype html><title>Sign in - Stockroom</title><h1>Sign in</h1>${req.method === "POST" ? "<p>Email and password are required.</p>" : ""}<form method="post"><p><input name="email" type="email" placeholder="Email"></p><p><input name="password" type="password" placeholder="Password"></p><button>Sign in</button></form>`);
    }
    if (path === "/logout") return go("/login", { "set-cookie": "session=; Path=/; Max-Age=0" });
    if (!/session=1/.test(req.headers.cookie ?? "")) return go("/login");
    if (path === "/") return go("/products");
    const saving = req.method === "POST";
    if (saving && bug === "saveCrashes") return send("<h1>500</h1><p>Something went wrong on our side.</p>", 500);
    const keep = bug !== "notSaved";

    if (path === "/products" && !saving) {
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const all = db.products.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q));
      const pages = Math.max(1, Math.ceil(all.length / PAGE));
      const page = Math.min(pages, Math.max(1, Number(url.searchParams.get("page")) || 1));
      const rows = all.slice((page - 1) * PAGE, page * PAGE).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.sku)}</td><td>${p.category}</td><td>${money(p.price)}</td><td>${p.stock}</td><td>${p.active ? "On sale" : "Hidden"}</td><td><a href="/products/${p.id}/edit">Edit</a> <form class="inline" method="post" action="/products/${p.id}/delete" onsubmit="return confirm('Delete ${esc(p.name)}?')"><button>Delete</button></form></td></tr>`).join("");
      const links = Array.from({ length: pages }, (_, i) => (i + 1 === page ? `<b>${i + 1}</b>` : `<a href="/products?q=${encodeURIComponent(q)}&page=${i + 1}">${i + 1}</a>`)).join(" ");
      return send(layout("Products", `<form><input name="q" placeholder="Search by name or SKU" value="${esc(url.searchParams.get("q") ?? "")}"> <button>Search</button> <a href="/products/new">New product</a></form>
<table><thead><tr><th>Name</th><th>SKU</th><th>Category</th><th>Price</th><th>Stock</th><th>Status</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="7">Nothing found</td></tr>'}</tbody></table><p>${links}</p>`, flash));
    }
    if (path === "/products/new" && !saving) return send(layout("New product", productForm({}, "/products/new")));
    if (path === "/products/new") {
      const p = readProduct(form);
      const error = invalid(p);
      if (error) return send(layout("New product", productForm(p, path, error)), 422);
      if (bug === "notesLostOnCreate") p.notes = "";
      if (bug === "priceRounded") p.price = Math.floor(p.price);
      if (keep) db.products.push({ id: next.product++, ...p });
      if (bug === "savedTwice") db.products.push({ id: next.product++, ...p });
      return go("/products?done=Product+saved");
    }
    const hit = /^\/products\/(\d+)\/(edit|delete)$/.exec(path);
    if (hit) {
      const at = db.products.findIndex((p) => p.id === Number(hit[1]));
      const old = db.products[at];
      if (!old) return send(layout("Not found", "<p>That product does not exist.</p>"), 404);
      if (hit[2] === "delete" && saving) {
        if (keep) db.products.splice(at, bug === "deletesNeighbour" ? 2 : 1);
        return go("/products?done=Product+deleted");
      }
      if (!saving) return send(layout("Edit product", productForm(old, path)));
      const p = readProduct(form);
      const error = invalid(p);
      if (error) return send(layout("Edit product", productForm(p, path, error)), 422);
      if (bug === "notesLostOnEdit") p.notes = "";
      if (keep) db.products[at] = { id: old.id, ...p };
      return go("/products?done=Product+saved");
    }
    if (path === "/suppliers" && saving) {
      const s = { name: (form.get("name") ?? "").trim(), email: (form.get("email") ?? "").trim(), phone: (form.get("phone") ?? "").trim() };
      if (!s.name) return go("/suppliers?done=Name+is+required");
      if (keep) db.suppliers.push({ id: next.supplier++, ...s });
      return go("/suppliers?done=Supplier+added");
    }
    const gone = /^\/suppliers\/(\d+)\/remove$/.exec(path);
    if (gone && saving) { if (keep) db.suppliers = db.suppliers.filter((s) => s.id !== Number(gone[1])); return go("/suppliers?done=Supplier+removed"); }
    if (path === "/suppliers") return send(layout("Suppliers", `<div class="cards">${db.suppliers.map((s) => `<div class="card"><h3>${esc(s.name)}</h3><p>${esc(s.email)}</p><p>${esc(s.phone)}</p><form method="post" action="/suppliers/${s.id}/remove" onsubmit="return confirm('Remove this supplier?')"><button>Remove</button></form></div>`).join("")}</div>
<details><summary>Add a supplier</summary><form method="post" action="/suppliers"><label>Company name <input name="name"></label><label>Contact email <input name="email" type="email"></label><label>Phone number <input name="phone"></label><button>Add</button></form></details>`, flash));
    if (path === "/orders" && saving) {
      const product = db.products.find((p) => p.id === Number(form.get("product")));
      const quantity = Number(form.get("quantity"));
      if (!product || !(quantity > 0)) return go("/orders?done=Choose+a+product+and+a+quantity");
      if (keep) { db.orders.push({ id: next.order++, productId: product.id, quantity, priority: form.get("priority") ?? "Normal", status: "Pending" }); if (bug !== "stockNotReduced") product.stock -= quantity; }
      return go("/orders?done=Order+placed");
    }
    const got = /^\/orders\/(\d+)\/receive$/.exec(path);
    if (got && saving) { const o = db.orders.find((x) => x.id === Number(got[1])); if (o && keep) o.status = "Received"; return go("/orders?done=Order+updated"); }
    if (path === "/orders") return send(layout("Orders", `<table><thead><tr><th>Product</th><th>Quantity</th><th>Priority</th><th>Status</th><th></th></tr></thead><tbody>${db.orders.map((o) => `<tr><td>${esc(db.products.find((p) => p.id === o.productId)?.name ?? "(deleted product)")}</td><td>${o.quantity}</td><td>${o.priority}</td><td>${o.status}</td><td>${o.status === "Pending" ? `<form class="inline" method="post" action="/orders/${o.id}/receive"><button>Mark as received</button></form>` : ""}</td></tr>`).join("")}</tbody></table>
<h2>Place an order</h2><p>Placing an order takes the units out of stock.</p><form method="post" action="/orders"><label for="o1">Product</label><select id="o1" name="product"><option value="">Select</option>${db.products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select><label for="o2">Quantity</label><input id="o2" name="quantity" type="number">
<fieldset><legend>Priority</legend><label><input type="radio" name="priority" value="Normal" checked> Normal</label><label><input type="radio" name="priority" value="Urgent"> Urgent</label></fieldset><button>Place order</button></form>`, flash));
    return send(layout("Not found", "<p>Nothing here.</p>"), 404);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const sort = (rows: object[]) => rows.map((r) => JSON.stringify(r)).sort();
  return {
    base,
    close: () => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
    /** Final data without ids. */
    readData: () => ({
      products: sort(db.products.map(({ id: _, ...p }) => p)), suppliers: sort(db.suppliers.map(({ id: _, ...s }) => s)),
      orders: sort(db.orders.map(({ id: _, productId, ...o }) => ({ product: db.products.find((p) => p.id === productId)?.name ?? "(deleted)", ...o }))),
    }),
    /** Runs the perfect solution as the browser would send it. */
    solve: async (posts: Post[]) => { for (const [path, data] of posts) await fetch(base + path, { method: "POST", redirect: "manual", headers: { cookie: "session=1" }, body: new URLSearchParams(data) }); },
  };
}
