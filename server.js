// Servidor mínimo (sem dependências): serve o painel e repassa /api para a API do Paradice.
// Assim o navegador fala só com o seu domínio (sem CORS) e o token não passa por terceiros.
const http = require("http");
const fs = require("fs");
const path = require("path");

const UPSTREAM = process.env.UPSTREAM || "https://api.paradice.in/api.php";
const PORT = process.env.PORT || 3000;
// Procura o painel: index.html, public/index.html ou qualquer .html na pasta do servidor.
function findPage() {
  const cands = ["index.html", "public/index.html", "paradice-dice-lab.html"].map(f => path.join(__dirname, f));
  for (const f of cands) if (fs.existsSync(f)) return f;
  const any = fs.readdirSync(__dirname).find(f => f.toLowerCase().endsWith(".html"));
  return any ? path.join(__dirname, any) : null;
}

http.createServer(async (req, res) => {
  try {
    if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) {
      const page = findPage();
      if (!page) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("Painel não encontrado. Arquivos na pasta do servidor (" + __dirname + "):\n" + fs.readdirSync(__dirname).join("\n") + "\n\nEnvie o arquivo index.html para a mesma pasta do server.js.");
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(fs.readFileSync(page));
    }
    if (req.method === "POST" && req.url === "/api") {
      const chunks = [];
      for await (const c of req) { chunks.push(c); if (Buffer.concat(chunks).length > 1e6) throw new Error("corpo grande demais"); }
      const headers = { "Content-Type": "application/json", "Accept": "application/json", "Accept-Language": "EN" };
      const tok = (req.headers["x-access-token"] || "").trim();
      if (tok) { headers["X-Access-Token"] = tok; headers["Authorization"] = "Bearer " + tok; }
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

process.on("uncaughtException", e => console.error("erro:", e.message));
