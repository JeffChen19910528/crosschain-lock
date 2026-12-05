/**
 * ui/server.js — UI 靜態頁面 + 最小化 API
 * 不提供通用 RPC 代理：測試鏈帳號是解鎖狀態，代理等於把全部帳號
 * （含 Oracle）與 hardhat_* 管理方法交給任何能連到本服務的人。
 * 只開放兩個動作：讀取狀態、以一般使用者帳號發送跨鏈鎖定。
 */
const express = require("express");
const path    = require("path");
const { parseEther, formatEther } = require("ethers");
const { createRpc, toHex } = require("../scripts/lib/rpc");
const { loadDeployment } = require("../scripts/lib/artifacts");
const { CHAIN_A, CHAIN_B, UI, CONTRACT, ORACLE_ACCOUNT_INDEX } = require("../config/network");

const CHAINS = { A: CHAIN_A, B: CHAIN_B };
const ROUTES = { AtoB: ["A", "B"], BtoA: ["B", "A"] };

class BadRequest extends Error {}

const client = (key) => createRpc(CHAINS[key].httpUrl, { timeoutMs: 5000, retries: 1 });
const userAccounts = async (rpc) => (await rpc.call("eth_accounts")).filter((_, i) => i !== ORACLE_ACCOUNT_INDEX);

async function readChain(key) {
  const rpc = client(key);
  const lock = loadDeployment(CHAINS[key], "LockBridge");
  const release = loadDeployment(CHAINS[key], "ReleaseBridge");
  const accounts = await userAccounts(rpc);
  const nonceCall = { to: lock.address, data: lock.iface.encodeFunctionData("nextNonce") };
  const [lockBal, releaseBal, accountBal, nonce] = await rpc.batch([
    ["eth_getBalance", [lock.address, "latest"]],
    ["eth_getBalance", [release.address, "latest"]],
    ["eth_getBalance", [accounts[0], "latest"]],
    ["eth_call", [nonceCall, "latest"]],
  ]);
  return {
    accounts,
    lockAddress: lock.address,
    releaseAddress: release.address,
    lockBalance: formatEther(lockBal),
    releaseBalance: formatEther(releaseBal),
    accountBalance: formatEther(accountBal),
    nonce: BigInt(nonce).toString(),
  };
}

function pickAccount(accounts, index, field) {
  if (!Number.isInteger(index) || index < 0 || index >= accounts.length) {
    throw new BadRequest(`Invalid ${field}`);
  }
  return accounts[index];
}

function parseAmount(value) {
  if (typeof value !== "string" || !/^\d{1,6}(\.\d{1,18})?$/.test(value)) throw new BadRequest("Invalid amount");
  const wei = parseEther(value);
  if (wei <= 0n || wei > parseEther(UI.maxAmountEth)) {
    throw new BadRequest(`Amount must be > 0 and <= ${UI.maxAmountEth} ETH`);
  }
  return wei;
}

async function sendBridge({ direction, senderIndex, targetIndex, amountEth }) {
  if (typeof direction !== "string" || !Object.hasOwn(ROUTES, direction)) throw new BadRequest("Invalid direction");
  const value = parseAmount(amountEth);
  const [srcKey, dstKey] = ROUTES[direction];
  const rpc = client(srcKey);
  const [senders, targets] = await Promise.all([userAccounts(rpc), userAccounts(client(dstKey))]);
  const sender = pickAccount(senders, senderIndex, "senderIndex");
  const target = pickAccount(targets, targetIndex, "targetIndex");

  const lock = loadDeployment(CHAINS[srcKey], "LockBridge");
  const hash = await rpc.call("eth_sendTransaction", [{
    from: sender, to: lock.address, value: toHex(value), gas: toHex(CONTRACT.LOCK_GAS_LIMIT),
    data: lock.iface.encodeFunctionData("lockAndBridge", [target]),
  }]);
  const receipt = await rpc.waitReceipt(hash);
  const event = receipt.logs.map(l => lock.iface.parseLog(l)).find(e => e?.name === "CrossChainRequest");
  return { txHash: hash, nonce: event?.args.nonce.toString() ?? null, sender, target };
}

/** 擋 DNS rebinding（Host）與跨站請求（Origin / Content-Type） */
function localOnly(req, res, next) {
  const port = req.socket.localPort;
  const allowed = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (!allowed.includes(req.headers.host)) return res.status(403).json({ error: "Forbidden host" });
  const { origin } = req.headers;
  if (origin && !allowed.some(h => origin === `http://${h}`)) {
    return res.status(403).json({ error: "Forbidden origin" });
  }
  if (req.method === "POST" && !req.is("application/json")) {
    return res.status(415).json({ error: "Content-Type must be application/json" });
  }
  next();
}

function securityHeaders(req, res, next) {
  res.set({
    "Content-Security-Policy":
      "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  next();
}

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders, localOnly);
  app.use(express.static(path.join(__dirname, "public")));
  app.use(express.json({ limit: "2kb" }));

  app.get("/api/state", async (req, res, next) => {
    try {
      const [A, B] = await Promise.all([readChain("A"), readChain("B")]);
      res.json({ A, B });
    } catch (err) { next(err); }
  });

  app.post("/api/bridge", async (req, res, next) => {
    try { res.json(await sendBridge(req.body || {})); }
    catch (err) { next(err); }
  });

  app.use((req, res) => res.status(404).json({ error: "Not found" }));
  // 不回傳堆疊或內部路徑
  app.use((err, req, res, _next) => {
    if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: "Bad request" });
    console.error("[UI]", err.message);
    res.status(502).json({ error: "Chain request failed — check server log" });
  });
  return app;
}

if (require.main === module) {
  createApp().listen(UI.port, UI.host, () => {
    console.log(`[UI] Server running at http://localhost:${UI.port} (bound to ${UI.host} only)`);
  });
}

module.exports = { createApp };
