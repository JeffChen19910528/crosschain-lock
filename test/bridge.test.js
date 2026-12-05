/**
 * 合約與 Oracle 元件的回歸測試（in-process Hardhat 網路，不需啟動節點）
 * 執行：npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const hre = require("hardhat");
const { Interface, concat, id, parseEther, ZeroAddress } = require("ethers");
const WorkQueue = require("../oracle/workQueue");
const Checkpoint = require("../oracle/checkpoint");
const { latencyStats, calcTpsBySecond } = require("../stress-test/lib/stats");
const { markReordering } = require("../stress-test/lib/runners");

const send = (method, params = []) => hre.network.provider.request({ method, params });
const hex = (n) => "0x" + BigInt(n).toString(16);

async function receiptOf(tx) {
  const hash = await send("eth_sendTransaction", [{ gas: hex(3_000_000), ...tx }]);
  return send("eth_getTransactionReceipt", [hash]);
}

async function deploy(from, name, args) {
  const { abi, bytecode } = await hre.artifacts.readArtifact(name);
  const iface = new Interface(abi);
  const receipt = await receiptOf({ from, data: concat([bytecode, iface.encodeDeploy(args)]) });
  const address = receipt.contractAddress;
  return {
    address, iface,
    tx: (from, method, args, value = 0n) =>
      receiptOf({ from, to: address, value: hex(value), data: iface.encodeFunctionData(method, args) }),
    read: async (method, args = []) => iface.decodeFunctionResult(method,
      await send("eth_call", [{ to: address, data: iface.encodeFunctionData(method, args) }, "latest"]))[0],
    events: (receipt) => receipt.logs.filter(l => l.address === address).map(l => iface.parseLog(l).name),
  };
}

/** 部署「執行固定 runtime bytecode」的最小合約，用來模擬特殊收款者 */
async function deployRaw(from, runtime) {
  const len = (runtime.length / 2).toString(16).padStart(2, "0");
  return (await receiptOf({ from, data: `0x60${len}80600b6000396000f3${runtime}` })).contractAddress;
}

const balance = async (a) => BigInt(await send("eth_getBalance", [a, "latest"]));
const fresh = (n) => "0x" + id(`recipient-${n}`).slice(-40);

test("ReleaseBridge: batch isolation, replay protection, liquidity, access control", async () => {
  const [admin, oracle, other] = await send("eth_accounts");
  const bridge = await deploy(admin, "ReleaseBridge", [oracle]);
  await receiptOf({ from: admin, to: bridge.address, value: hex(parseEther("3")) });

  const rejecting = await deployRaw(admin, "60006000fd");   // 一律 revert
  const needsGas = await deployRaw(admin, "600160005500");  // 收款時寫 storage
  const one = parseEther("1");
  const items = [
    [id("a"), rejecting, one, 0],
    [id("b"), needsGas, one, 1],
    [id("c"), fresh("c"), one, 2],
    [id("d"), fresh("d"), one, 3], // 流動性不足（rejecting 的 1 ETH 已保留）
  ];

  await assert.rejects(bridge.tx(other, "releaseBatch", [items]), /Not oracle/);
  const receipt = await bridge.tx(oracle, "releaseBatch", [items]);
  assert.deepEqual(bridge.events(receipt),
    ["ReleaseDeferred", "CrossChainReleased", "CrossChainReleased", "InsufficientFunds"]);
  assert.equal(await balance(needsGas), one);
  assert.equal(await balance(fresh("c")), one);
  assert.equal(await bridge.read("pendingWithdrawals", [rejecting]), one);
  assert.equal(await bridge.read("processedRequests", [id("d")]), false);

  // 重放整批：已處理者略過，不重複付款
  await bridge.tx(oracle, "releaseBatch", [items.slice(0, 3)]);
  assert.equal(await balance(fresh("c")), one);

  // 補足資金後可完成先前不足的請求
  await receiptOf({ from: admin, to: bridge.address, value: hex(one) });
  await bridge.tx(oracle, "releaseBatch", [[items[3]]]);
  assert.equal(await balance(fresh("d")), one);
  await assert.rejects(bridge.tx(other, "withdraw", [other]), /Nothing to withdraw/);
});

test("ReleaseBridge: a full batch fits the oracle gas budget; too little gas reverts instead of deferring", async () => {
  const { CONTRACT, ORACLE } = require("../config/network");
  const [admin, oracle] = await send("eth_accounts");
  const bridge = await deploy(admin, "ReleaseBridge", [oracle]);
  await receiptOf({ from: admin, to: bridge.address, value: hex(parseEther("1")) });
  const items = Array.from({ length: ORACLE.MAX_BATCH }, (_, i) => [id(`x${i}`), fresh(`x${i}`), 1000n, i]);
  const data = bridge.iface.encodeFunctionData("releaseBatch", [items]);
  const gas = CONTRACT.BATCH_BASE_GAS + items.length * CONTRACT.RELEASE_GAS_PER_ITEM;
  assert.ok(gas < 2 ** 24);

  await assert.rejects(receiptOf({ from: oracle, to: bridge.address, data, gas: hex(600000) }));
  const receipt = await receiptOf({ from: oracle, to: bridge.address, data, gas: hex(gas) });
  assert.equal(bridge.events(receipt).filter(n => n === "CrossChainReleased").length, items.length);
});

test("ReleaseBridge: a full batch of gas-burning recipients still fits the budget (no oracle DoS)", async () => {
  const { CONTRACT, ORACLE } = require("../config/network");
  const [admin, oracle] = await send("eth_accounts");
  const bridge = await deploy(admin, "ReleaseBridge", [oracle]);
  await receiptOf({ from: admin, to: bridge.address, value: hex(parseEther("1")) });
  const items = [];
  for (let i = 0; i < ORACLE.MAX_BATCH; i++) {
    items.push([id(`burn${i}`), await deployRaw(admin, "5b600056"), 1000n, i]); // 無窮迴圈
  }
  const gas = CONTRACT.BATCH_BASE_GAS + items.length * CONTRACT.RELEASE_GAS_PER_ITEM;
  assert.ok(gas < 2 ** 24);
  const receipt = await receiptOf({
    from: oracle, to: bridge.address, gas: hex(gas), data: bridge.iface.encodeFunctionData("releaseBatch", [items]),
  });
  assert.equal(bridge.events(receipt).filter(n => n === "ReleaseDeferred").length, items.length);
});

test("LockBridge: unique ids, oracle-only idempotent batch confirm, input checks", async () => {
  const [admin, oracle, user] = await send("eth_accounts");
  const bridge = await deploy(admin, "LockBridge", [oracle]);
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const r = await bridge.tx(user, "lockAndBridge", [user], 5n);
    ids.push(r.logs[0].topics[1]);
  }
  assert.notEqual(ids[0], ids[1]);
  await assert.rejects(bridge.tx(user, "lockAndBridge", [user], 0n), /Amount/);
  await assert.rejects(bridge.tx(user, "lockAndBridge", [ZeroAddress], 1n), /Invalid target/);
  await assert.rejects(bridge.tx(user, "confirmReleaseBatch", [ids]), /Not oracle/);
  assert.equal(bridge.events(await bridge.tx(oracle, "confirmReleaseBatch", [ids])).length, 2);
  assert.equal(bridge.events(await bridge.tx(oracle, "confirmReleaseBatch", [[...ids, id("unknown")]])).length, 0);
  assert.equal(await bridge.read("requestStatus", [ids[0]]), 2n);
});

test("WorkQueue: FIFO, dedupe, delayed retry", () => {
  let now = 0;
  const q = new WorkQueue({ retryBaseMs: 100, retryMaxMs: 1000, now: () => now });
  for (const k of ["a", "b", "c", "a"]) q.add({ id: k });
  const first = q.take(2);
  assert.deepEqual(first.map(i => i.id), ["a", "b"]);
  q.retry(first);
  assert.deepEqual(q.take(10).map(i => i.id), ["c"]);
  assert.equal(q.pendingCount, 2);
  now = 100;
  assert.deepEqual(q.take(10).map(i => i.id), ["a", "b"]);
});

test("Checkpoint: cursor never passes unfinished work and survives restart", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ckpt-")), "s.json");
  const c = new Checkpoint(file, "gen1", 10);
  c.track(11); c.track(13); c.scanned = 20; c.flush();
  assert.equal(c.cursor, 10);
  c.done(11); c.flush();
  assert.equal(new Checkpoint(file, "gen1", 10).cursor, 12);
  c.done(13); c.flush();
  assert.equal(new Checkpoint(file, "gen1", 10).cursor, 20);
  assert.equal(new Checkpoint(file, "gen2", 10).cursor, 9); // 鏈重啟 → 作廢
});

test("stats: large inputs, percentiles, TOD reorder detection", () => {
  const rows = Array.from({ length: 300000 }, (_, i) => ({ status: "success", latency: i % 100 + 1, startedAt: i }));
  assert.deepEqual(latencyStats(rows), { avg: 51, min: 1, max: 100, p50: 50, p95: 95, p99: 99 });
  assert.equal(calcTpsBySecond(rows).length, 300);

  const mk = (txIndexInBlock) => ({ status: "success", blockNumber: 1, txIndexInBlock });
  const reversed = [mk(2), mk(1), mk(0)];
  markReordering(reversed);
  assert.deepEqual(reversed.map(r => r.todReordered), [true, false, true]); // 中間那筆順位不變
  const inOrder = [mk(0), mk(1), mk(2)];
  markReordering(inOrder);
  assert.deepEqual(inOrder.map(r => r.todReordered), [false, false, false]);
});

test("UI server: rejects foreign host/origin, non-JSON, bad input, and exposes no RPC proxy", async (t) => {
  const http = require("http");
  const server = require("../ui/server").createApp().listen(0, "127.0.0.1");
  await new Promise(r => server.once("listening", r));
  t.after(() => server.close());
  const { port } = server.address();
  const req = (p, { method = "GET", headers = {}, body } = {}) => new Promise((resolve) => {
    const r = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      let d = ""; res.on("data", c => d += c); res.on("end", () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
    });
    r.end(body);
  });
  const json = { "content-type": "application/json" };
  assert.equal((await req("/", { headers: { host: "evil.example" } })).status, 403);
  assert.equal((await req("/", { headers: { origin: "http://evil.example" } })).status, 403);
  assert.equal((await req("/api/bridge", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" })).status, 415);
  assert.equal((await req("/api/bridge", { method: "POST", headers: json, body: '{"direction":"__proto__"}' })).status, 400);
  const bad = await req("/api/bridge", { method: "POST", headers: json, body: "{bad" });
  assert.equal(bad.status, 400);
  assert.doesNotMatch(bad.body, /at |SyntaxError/);
  for (const p of ["/rpc/chainA", "/server.js", "/build/chainA/LockBridge.json"]) assert.equal((await req(p)).status, 404);
  const home = await req("/");
  assert.match(home.headers["content-security-policy"], /default-src 'self'/);
  assert.equal(home.headers["x-powered-by"], undefined);
});
