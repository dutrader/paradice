// Servidor mínimo (sem dependências): serve o painel e repassa /api para a API do Paradice.
// Assim o navegador fala só com o seu domínio (sem CORS) e o token não passa por terceiros.
const http = require("http");
const fs = require("fs");
const path = require("path");

const UPSTREAM = process.env.UPSTREAM || "https://api.paradice.in/api.php";
const PORT = process.env.PORT || 3000;
const INDEX = path.join(__dirname, "index.html");

http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return fs.createReadStream(INDEX).pipe(res);
    }
    if (req.method === "POST" && req.url === "/api") {
      const chunks = [];
      for await (const c of req) { chunks.push(c); if (Buffer.concat(chunks).length > 1e6) throw new Error("corpo grande demais"); }
      const headers = { "Content-Type": "application/json", "Accept": "application/json", "Accept-Language": "EN" };
      if (req.headers["x-access-token"]) headers["X-Access-Token"] = req.headers["x-access-token"];
      const r = await fetch(UPSTREAM, { method: "POST", headers, body: Buffer.concat(chunks) });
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
