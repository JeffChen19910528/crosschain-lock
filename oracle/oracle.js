require("dotenv").config({ path: __dirname + "/.env" });
const { Web3 } = require("web3");
const LockQueue = require("./lockQueue");
const fs = require("fs");
const path = require("path");

const CHAIN_A_URL = process.env.CHAIN_A_URL || "http://127.0.0.1:8545";
const CHAIN_B_URL = process.env.CHAIN_B_URL || "http://127.0.0.1:8546";

const WS_CHAIN_A_URL = CHAIN_A_URL.replace("http://", "ws://").replace("https://", "wss://");

const webA = new Web3(new Web3.providers.WebsocketProvider(WS_CHAIN_A_URL));
const webB = new Web3(CHAIN_B_URL);

// 讀取 Truffle 建置後的 ABI & 合約地址
function loadContract(buildPath, web3Instance) {
  const artifact = JSON.parse(fs.readFileSync(buildPath, "utf8"));
  const networkIds = Object.keys(artifact.networks);
  if (networkIds.length === 0) throw new Error(`No deployed network in ${buildPath}`);
  const address = artifact.networks[networkIds[networkIds.length - 1]].address;
  return new web3Instance.eth.Contract(artifact.abi, address);
}

let lockBridge, releaseBridge, oracleAccount;
const lockQueue = new LockQueue();

async function init() {
  console.log("[Oracle] Initializing...");

  lockBridge    = loadContract(path.join(__dirname, "../build/chainA/LockBridge.json"), webA);
  releaseBridge = loadContract(path.join(__dirname, "../build/chainB/ReleaseBridge.json"), webB);

  const accountsB = await webB.eth.getAccounts();
  oracleAccount = accountsB[0];
  console.log(`[Oracle] Oracle account: ${oracleAccount}`);

  // 訂閱 Chain A 的 CrossChainRequest 事件（Web3 v4 需 await）
  const subscription = await lockBridge.events.CrossChainRequest({ fromBlock: "latest" });
  subscription.on("data", (event) => {
    const { requestId, sender, amount, nonce, targetAddress } = event.returnValues;
    console.log(`[Oracle] Received CrossChainRequest | nonce=${nonce} requestId=${requestId.slice(0, 10)}...`);

    // 放入序列化佇列
    lockQueue.enqueue(() =>
      processRelease(requestId, targetAddress, amount, nonce)
    ).catch(err => console.error("[Oracle] Queue error:", err.message));
  });
  subscription.on("error", (err) => console.error("[Oracle] Event error:", err.message));

  console.log("[Oracle] Listening for CrossChainRequest events on Chain A...");
  console.log(`[Oracle] Chain A WS: ${WS_CHAIN_A_URL}`);
  console.log(`[Oracle] Chain B RPC: ${CHAIN_B_URL}`);
}

async function processRelease(requestId, recipient, amount, nonce) {
  console.log(`[Oracle] Processing release | nonce=${nonce} to=${recipient} amount=${amount}`);
  try {
    const gas = await releaseBridge.methods
      .release(requestId, recipient, amount, nonce)
      .estimateGas({ from: oracleAccount });

    const tx = await releaseBridge.methods
      .release(requestId, recipient, amount, nonce)
      .send({ from: oracleAccount, gas: Math.ceil(Number(gas) * 1.2) });

    console.log(`[Oracle] Released | txHash=${tx.transactionHash} nonce=${nonce}`);

    // 回呼 Chain A 確認
    const accountsA = await webA.eth.getAccounts();
    await lockBridge.methods
      .confirmRelease(requestId)
      .send({ from: accountsA[0], gas: 100000 });

    return tx;
  } catch (err) {
    console.error(`[Oracle] Release failed | nonce=${nonce}:`, err.message);
    throw err;
  }
}

init().catch(console.error);
