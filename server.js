// Servidor mínimo (sem dependências): serve o painel e repassa /api para a API do Paradice.
// O navegador fala só com o seu domínio (sem CORS) e o token não passa por terceiros.
const http = require("http");
const fs = require("fs");
const path = require("path");

const UPSTREAM = process.env.UPSTREAM || "https://api.paradice.in/api.php";
const PORT = process.env.PORT || 3000;

function findHtml() {
  const preferred = path.join(__dirname, "index.html");
  if (fs.existsSync(preferred)) return preferred;
  const any = fs.readdirSync(__dirname).find(f => f.toLowerCase().endsWith(".html"));
  return any ? path.join(__dirname, any) : null;
}

http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/health") { res.writeHead(200); return res.end("ok"); }
    if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) {
      const file = findHtml();
      if (!file) { res.writeHead(404); return res.end("html não encontrado"); }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method === "POST" && req.url === "/api") {
      // só aceita chamadas vindas do próprio painel (evita virar proxy aberto)
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) { res.writeHead(403); return res.end("origem negada"); }
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 1e6) throw new Error("corpo grande demais"); chunks.push(c); }
      const headers = { "Content-Type": "application/json", "Accept": "application/json", "Accept-Language": "EN" };
      if (req.headers["x-access-token"]) headers["X-Access-Token"] = req.headers["x-access-token"];
      // timeout evita que uma chamada pendurada congele o laço de apostas
      const r = await fetch(UPSTREAM, { method: "POST", headers, body: Buffer.concat(chunks), signal: AbortSignal.timeout(15000) });
      const body = await r.text();
      res.writeHead(r.status, { "Content-Type": r.headers.get("content-type") || "application/json", "Cache-Control": "no-store" });
      return res.end(body);
    }
    res.writeHead(404); res.end("not found");
  } catch (e) {
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ errors: [{ message: "proxy: " + e.message }] }));
  }
}).listen(PORT, () => console.log("ouvindo na porta " + PORT));
