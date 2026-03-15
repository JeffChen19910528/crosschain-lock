const express = require("express");
const path    = require("path");
const http    = require("http");

const app = express();
app.use(express.json());

// 靜態資源：ui/ 目錄
app.use(express.static(path.join(__dirname)));

// 讓前端能讀取 build artifacts
app.use("/build", express.static(path.join(__dirname, "../build")));

// 本地提供 Web3，不依賴 CDN（避免網路問題）
app.get("/web3.min.js", (req, res) => {
  res.sendFile(path.join(__dirname, "../node_modules/web3/dist/web3.min.js"));
});

// ---- RPC 代理：解決瀏覽器 CORS 問題 ----
// Hardhat 的 CORS preflight 只允許 GET，不允許 POST
// 透過此代理，瀏覽器只向同源的 localhost:3000 發請求，由 server 轉發給 Hardhat
function rpcProxy(targetPort) {
  return (req, res) => {
    const body = JSON.stringify(req.body);
    const options = {
      hostname: "127.0.0.1",
      port: targetPort,
      path: "/",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      },
    };
    const proxyReq = http.request(options, (proxyRes) => {
      res.status(proxyRes.statusCode);
      res.set("Content-Type", "application/json");
      proxyRes.pipe(res);
    });
    proxyReq.on("error", (err) => {
      res.status(502).json({ error: `Chain proxy error: ${err.message}` });
    });
    proxyReq.write(body);
    proxyReq.end();
  };
}

app.post("/rpc/chainA", rpcProxy(8545));
app.post("/rpc/chainB", rpcProxy(8546));

app.listen(3000, () => {
  console.log("[UI] Server running at http://localhost:3000");
  console.log("[UI] RPC proxy: /rpc/chainA → :8545 | /rpc/chainB → :8546");
});
