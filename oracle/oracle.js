require("dotenv").config({ path: __dirname + "/.env" });
const Relayer = require("./relayer");
const { createRpc } = require("../scripts/lib/rpc");
const { loadDeployment } = require("../scripts/lib/artifacts");
const { CHAIN_A, CHAIN_B, ORACLE_ACCOUNT_INDEX } = require("../config/network");

async function connect(chain) {
  const rpc = createRpc(chain.httpUrl);
  const [chainId, accounts] = await rpc.batch([["eth_chainId"], ["eth_accounts"]]);
  if (Number(chainId) !== chain.chainId) {
    throw new Error(`${chain.name}: unexpected chainId ${Number(chainId)} (expected ${chain.chainId})`);
  }
  return {
    rpc,
    oracle: accounts[ORACLE_ACCOUNT_INDEX],
    lock: loadDeployment(chain, "LockBridge"),
    release: loadDeployment(chain, "ReleaseBridge"),
  };
}

async function main() {
  console.log("[Oracle] Initializing bidirectional oracle...");
  const [a, b] = await Promise.all([connect(CHAIN_A), connect(CHAIN_B)]);

  // 兩個方向各自獨立的管線，互不阻塞
  const relayers = [
    new Relayer({ name: "AtoB", source: a, target: b }),
    new Relayer({ name: "BtoA", source: b, target: a }),
  ];
  await Promise.all(relayers.map(r => r.start()));
  console.log("[Oracle] Relaying both directions...");

  const shutdown = async () => {
    await Promise.all(relayers.map(r => r.stop()));
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch(err => {
  console.error("[Oracle] Fatal:", err.message);
  process.exit(1);
});
