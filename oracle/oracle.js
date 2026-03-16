require("dotenv").config({ path: __dirname + "/.env" });
const { Web3 } = require("web3");
const LockQueue = require("./lockQueue");
const fs = require("fs");
const path = require("path");

const CHAIN_A_URL    = process.env.CHAIN_A_URL || "http://127.0.0.1:8545";
const CHAIN_B_URL    = process.env.CHAIN_B_URL || "http://127.0.0.1:8546";
const WS_CHAIN_A_URL = CHAIN_A_URL.replace("http://", "ws://").replace("https://", "wss://");
const WS_CHAIN_B_URL = CHAIN_B_URL.replace("http://", "ws://").replace("https://", "wss://");

// 兩條鏈各自用 WebSocket（可同時訂閱事件和發送交易）
const webA = new Web3(new Web3.providers.WebsocketProvider(WS_CHAIN_A_URL));
const webB = new Web3(new Web3.providers.WebsocketProvider(WS_CHAIN_B_URL));

function loadContract(buildPath, web3Instance) {
  const artifact = JSON.parse(fs.readFileSync(buildPath, "utf8"));
  const networkIds = Object.keys(artifact.networks);
  if (networkIds.length === 0) throw new Error(`No deployed network in ${buildPath}`);
  const address = artifact.networks[networkIds[networkIds.length - 1]].address;
  return new web3Instance.eth.Contract(artifact.abi, address);
}

// A→B 方向
let lockBridgeA, releaseBridgeB;
// B→A 方向
let lockBridgeB, releaseBridgeA;

let oracleAccountA, oracleAccountB;

// 兩個獨立序列化佇列，各自不阻塞對方
const queueAtoB = new LockQueue();
const queueBtoA = new LockQueue();

async function init() {
  console.log("[Oracle] Initializing bidirectional oracle...");

  // 載入四個合約
  lockBridgeA    = loadContract(path.join(__dirname, "../build/chainA/LockBridge.json"),    webA);
  releaseBridgeA = loadContract(path.join(__dirname, "../build/chainA/ReleaseBridge.json"), webA);
  lockBridgeB    = loadContract(path.join(__dirname, "../build/chainB/LockBridge.json"),    webB);
  releaseBridgeB = loadContract(path.join(__dirname, "../build/chainB/ReleaseBridge.json"), webB);

  const accountsA = await webA.eth.getAccounts();
  const accountsB = await webB.eth.getAccounts();
  oracleAccountA = accountsA[0];
  oracleAccountB = accountsB[0];
  console.log(`[Oracle] Oracle A: ${oracleAccountA}`);
  console.log(`[Oracle] Oracle B: ${oracleAccountB}`);

  // 訂閱 Chain A CrossChainRequest → 在 Chain B 釋放（A→B）
  const subA = await lockBridgeA.events.CrossChainRequest({ fromBlock: "latest" });
  subA.on("data", (event) => {
    const { requestId, sender, amount, nonce, targetAddress } = event.returnValues;
    console.log(`[Oracle A→B] CrossChainRequest | nonce=${nonce} requestId=${requestId.slice(0, 10)}...`);
    queueAtoB.enqueue(() =>
      processReleaseOnB(requestId, targetAddress, amount, nonce)
    ).catch(err => console.error("[Oracle A→B] Queue error:", err.message));
  });
  subA.on("error", (err) => console.error("[Oracle A→B] Event error:", err.message));

  // 訂閱 Chain B CrossChainRequest → 在 Chain A 釋放（B→A）
  const subB = await lockBridgeB.events.CrossChainRequest({ fromBlock: "latest" });
  subB.on("data", (event) => {
    const { requestId, sender, amount, nonce, targetAddress } = event.returnValues;
    console.log(`[Oracle B→A] CrossChainRequest | nonce=${nonce} requestId=${requestId.slice(0, 10)}...`);
    queueBtoA.enqueue(() =>
      processReleaseOnA(requestId, targetAddress, amount, nonce)
    ).catch(err => console.error("[Oracle B→A] Queue error:", err.message));
  });
  subB.on("error", (err) => console.error("[Oracle B→A] Event error:", err.message));

  console.log("[Oracle] Listening on both chains...");
  console.log(`[Oracle] Chain A WS: ${WS_CHAIN_A_URL}`);
  console.log(`[Oracle] Chain B WS: ${WS_CHAIN_B_URL}`);
}

// A→B：在 Chain B 釋放，回呼確認 Chain A LockBridge
async function processReleaseOnB(requestId, recipient, amount, nonce) {
  console.log(`[Oracle A→B] Releasing on Chain B | nonce=${nonce} to=${recipient} amount=${amount}`);
  try {
    const gas = await releaseBridgeB.methods
      .release(requestId, recipient, amount, nonce)
      .estimateGas({ from: oracleAccountB });

    const tx = await releaseBridgeB.methods
      .release(requestId, recipient, amount, nonce)
      .send({ from: oracleAccountB, gas: Math.ceil(Number(gas) * 1.2) });

    console.log(`[Oracle A→B] Released | txHash=${tx.transactionHash} nonce=${nonce}`);

    await lockBridgeA.methods
      .confirmRelease(requestId)
      .send({ from: oracleAccountA, gas: 100000 });

    return tx;
  } catch (err) {
    console.error(`[Oracle A→B] Release failed | nonce=${nonce}:`, err.message);
    throw err;
  }
}

// B→A：在 Chain A 釋放，回呼確認 Chain B LockBridge
async function processReleaseOnA(requestId, recipient, amount, nonce) {
  console.log(`[Oracle B→A] Releasing on Chain A | nonce=${nonce} to=${recipient} amount=${amount}`);
  try {
    const gas = await releaseBridgeA.methods
      .release(requestId, recipient, amount, nonce)
      .estimateGas({ from: oracleAccountA });

    const tx = await releaseBridgeA.methods
      .release(requestId, recipient, amount, nonce)
      .send({ from: oracleAccountA, gas: Math.ceil(Number(gas) * 1.2) });

    console.log(`[Oracle B→A] Released | txHash=${tx.transactionHash} nonce=${nonce}`);

    await lockBridgeB.methods
      .confirmRelease(requestId)
      .send({ from: oracleAccountB, gas: 100000 });

    return tx;
  } catch (err) {
    console.error(`[Oracle B→A] Release failed | nonce=${nonce}:`, err.message);
    throw err;
  }
}

init().catch(console.error);
