/**
 * Cross-Chain Lab — 前端邏輯
 * 使用 Web3.js 直接連接 Hardhat 測試鏈
 */

let web3A, web3B;
let lockBridgeContract, releaseBridgeContract;
let accountsA = [], accountsB = [];
const txHistory = [];

// ---- 初始化 ----
async function init() {
  try {
    // 透過 Express 代理連鏈，避免 Hardhat CORS 不允許 POST 的問題
    web3A = new Web3("http://localhost:3000/rpc/chainA");
    web3B = new Web3("http://localhost:3000/rpc/chainB");

    const [abiA, abiB] = await Promise.all([
      fetch("/build/chainA/LockBridge.json").then(r => r.json()),
      fetch("/build/chainB/ReleaseBridge.json").then(r => r.json()),
    ]);

    // 取得合約地址
    const netIdsA = Object.keys(abiA.networks);
    const netIdsB = Object.keys(abiB.networks);
    if (!netIdsA.length || !netIdsB.length) {
      throw new Error("合約尚未部署，請先執行 start-chains.sh");
    }
    const addrA = abiA.networks[netIdsA[netIdsA.length - 1]].address;
    const addrB = abiB.networks[netIdsB[netIdsB.length - 1]].address;

    lockBridgeContract    = new web3A.eth.Contract(abiA.abi, addrA);
    releaseBridgeContract = new web3B.eth.Contract(abiB.abi, addrB);

    document.getElementById("addrA").textContent = addrA;
    document.getElementById("addrB").textContent = addrB;

    // 載入帳號
    accountsA = await web3A.eth.getAccounts();
    accountsB = await web3B.eth.getAccounts();
    populateSelects();

    await refreshBalances();
    setStatus("idle", "就緒，等待操作...");
    console.log("[UI] Initialized successfully");
  } catch (err) {
    setStatus("error", `初始化失敗：${err.message}`);
    document.getElementById("addrA").textContent = "連線失敗";
    document.getElementById("addrB").textContent = "連線失敗";
  }
}

function populateSelects() {
  const senderSel = document.getElementById("senderSelect");
  const targetSel = document.getElementById("targetSelect");
  senderSel.innerHTML = accountsA.map((a, i) =>
    `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`
  ).join("");
  targetSel.innerHTML = accountsB.map((a, i) =>
    `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`
  ).join("");
}

async function refreshBalances() {
  try {
    const [balA, balB, nextNonce, accBalA, accBalB] = await Promise.all([
      lockBridgeContract.methods.getBalance().call(),
      releaseBridgeContract.methods.getBalance().call(),
      lockBridgeContract.methods.nextNonce().call(),
      accountsA.length ? web3A.eth.getBalance(accountsA[0]) : Promise.resolve("0"),
      accountsB.length ? web3B.eth.getBalance(accountsB[0]) : Promise.resolve("0"),
    ]);
    document.getElementById("balA").textContent  = parseFloat(web3A.utils.fromWei(balA.toString(), "ether")).toFixed(4) + " ETH";
    document.getElementById("balB").textContent  = parseFloat(web3B.utils.fromWei(balB.toString(), "ether")).toFixed(4) + " ETH";
    document.getElementById("nonceA").textContent = nextNonce.toString();
    document.getElementById("accBalA").textContent = parseFloat(web3A.utils.fromWei(accBalA.toString(), "ether")).toFixed(4) + " ETH";
    document.getElementById("accBalB").textContent = parseFloat(web3B.utils.fromWei(accBalB.toString(), "ether")).toFixed(4) + " ETH";
  } catch (err) {
    console.error("[UI] refreshBalances error:", err.message);
  }
}

// ---- 發送跨鏈交易 ----
async function sendTx() {
  const sender  = document.getElementById("senderSelect").value;
  const target  = document.getElementById("targetSelect").value;
  const amountEth = document.getElementById("amountInput").value;

  if (!sender || !target || !amountEth) {
    setStatus("error", "請填寫所有欄位");
    return;
  }

  const btn = document.getElementById("sendBtn");
  btn.disabled = true;
  setStatus("pending", '<span class="spinner"></span> 正在發送交易至 Chain A...');

  const amount = web3A.utils.toWei(amountEth, "ether");
  const t0 = Date.now();

  try {
    const tx = await lockBridgeContract.methods
      .lockAndBridge(target)
      .send({ from: sender, value: amount, gas: 200000 });

    const latency = Date.now() - t0;

    // 取得 requestId 和 nonce（從事件日誌）
    let requestId = "—", nonce = "—";
    const logs = tx.events?.CrossChainRequest?.returnValues;
    if (logs) {
      requestId = logs.requestId || "—";
      nonce     = logs.nonce?.toString() || "—";
    }

    txHistory.unshift({
      index: txHistory.length + 1,
      nonce,
      status: "success",
      sender,
      target,
      amount: amountEth,
      txHash: tx.transactionHash,
      timestamp: new Date().toLocaleString("zh-TW"),
      latency,
    });

    setStatus("success",
      `交易成功！TxHash: ${tx.transactionHash.slice(0,16)}... | 延遲: ${latency}ms`
    );
    renderTable();
    await refreshBalances();
  } catch (err) {
    txHistory.unshift({
      index: txHistory.length + 1,
      nonce: "—",
      status: "failed",
      sender,
      target,
      amount: amountEth,
      txHash: "—",
      timestamp: new Date().toLocaleString("zh-TW"),
      latency: Date.now() - t0,
      error: err.message,
    });
    setStatus("error", `交易失敗：${err.message.slice(0, 100)}`);
    renderTable();
  } finally {
    btn.disabled = false;
  }
}

function renderTable() {
  const tbody = document.getElementById("txTableBody");
  if (!txHistory.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="empty-state">尚無交易記錄</td></tr>';
    return;
  }
  tbody.innerHTML = txHistory.map(r => `
    <tr>
      <td>${r.index}</td>
      <td>${r.nonce}</td>
      <td><span class="status-pill pill-${r.status}">${r.status}</span></td>
      <td class="hash">${r.sender.slice(0,8)}...${r.sender.slice(-4)}</td>
      <td class="hash">${r.target.slice(0,8)}...${r.target.slice(-4)}</td>
      <td>${r.amount} ETH</td>
      <td class="hash">${r.txHash !== "—" ? r.txHash.slice(0,16) + "..." : "—"}</td>
      <td>${r.timestamp}</td>
    </tr>
  `).join("");
}

function setStatus(type, html) {
  const bar = document.getElementById("statusBar");
  const txt = document.getElementById("statusText");
  bar.className = `status-bar status-${type}`;
  txt.innerHTML = html;
}

// 啟動
window.addEventListener("DOMContentLoaded", init);
