/**
 * Cross-Chain Lab — 前端邏輯（雙向跨鏈）
 * 使用 Web3.js 直接連接 Hardhat 測試鏈
 */

let web3A, web3B;
let lockBridgeA, releaseBridgeA;   // Chain A 上的合約
let lockBridgeB, releaseBridgeB;   // Chain B 上的合約
let accountsA = [], accountsB = [];

const txHistory = [];
let direction = "AtoB"; // "AtoB" 或 "BtoA"

// ---- 初始化 ----
async function init() {
  try {
    web3A = new Web3("http://localhost:3000/rpc/chainA");
    web3B = new Web3("http://localhost:3000/rpc/chainB");

    const [abiLockA, abiReleaseA, abiReleaseB, abiLockB] = await Promise.all([
      fetch("/build/chainA/LockBridge.json").then(r => r.json()),
      fetch("/build/chainA/ReleaseBridge.json").then(r => r.json()),
      fetch("/build/chainB/ReleaseBridge.json").then(r => r.json()),
      fetch("/build/chainB/LockBridge.json").then(r => r.json()),
    ]);

    function getAddr(artifact) {
      const ids = Object.keys(artifact.networks);
      if (!ids.length) throw new Error("合約尚未部署，請先執行 start-chains.sh");
      return artifact.networks[ids[ids.length - 1]].address;
    }

    const addrLockA    = getAddr(abiLockA);
    const addrReleaseA = getAddr(abiReleaseA);
    const addrReleaseB = getAddr(abiReleaseB);
    const addrLockB    = getAddr(abiLockB);

    lockBridgeA    = new web3A.eth.Contract(abiLockA.abi,    addrLockA);
    releaseBridgeA = new web3A.eth.Contract(abiReleaseA.abi, addrReleaseA);
    releaseBridgeB = new web3B.eth.Contract(abiReleaseB.abi, addrReleaseB);
    lockBridgeB    = new web3B.eth.Contract(abiLockB.abi,    addrLockB);

    document.getElementById("addrLockA").textContent    = addrLockA;
    document.getElementById("addrReleaseA").textContent = addrReleaseA;
    document.getElementById("addrReleaseB").textContent = addrReleaseB;
    document.getElementById("addrLockB").textContent    = addrLockB;

    accountsA = await web3A.eth.getAccounts();
    accountsB = await web3B.eth.getAccounts();
    populateSelects();

    await refreshBalances();
    setStatus("idle", "就緒，等待操作...");
    console.log("[UI] Initialized successfully (bidirectional)");
  } catch (err) {
    setStatus("error", `初始化失敗：${err.message}`);
    ["addrLockA", "addrReleaseA", "addrReleaseB", "addrLockB"].forEach(id => {
      document.getElementById(id).textContent = "連線失敗";
    });
  }
}

// ---- 方向切換 ----
function setDirection(dir) {
  direction = dir;
  const btnAB = document.getElementById("dirBtnAtoB");
  const btnBA = document.getElementById("dirBtnBtoA");
  if (dir === "AtoB") {
    btnAB.className = "dir-btn active-a";
    btnBA.className = "dir-btn";
  } else {
    btnAB.className = "dir-btn";
    btnBA.className = "dir-btn active-b";
  }
  populateSelects();
}

function populateSelects() {
  const senderSel = document.getElementById("senderSelect");
  const targetSel = document.getElementById("targetSelect");
  const labelSender = document.getElementById("labelSender");
  const labelTarget = document.getElementById("labelTarget");

  if (direction === "AtoB") {
    labelSender.textContent = "發送帳號 (Chain A)";
    labelTarget.textContent = "目標地址 (Chain B)";
    senderSel.innerHTML = accountsA.map((a, i) =>
      `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`
    ).join("");
    targetSel.innerHTML = accountsB.map((a, i) =>
      `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`
    ).join("");
  } else {
    labelSender.textContent = "發送帳號 (Chain B)";
    labelTarget.textContent = "目標地址 (Chain A)";
    senderSel.innerHTML = accountsB.map((a, i) =>
      `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`
    ).join("");
    targetSel.innerHTML = accountsA.map((a, i) =>
      `<option value="${a}">account[${i}] ${a.slice(0,8)}...${a.slice(-6)}</option>`
    ).join("");
  }
}

async function refreshBalances() {
  try {
    const [balLockA, balReleaseA, nonceA, balReleaseB, balLockB, nonceB, accBalA, accBalB] =
      await Promise.all([
        lockBridgeA.methods.getBalance().call(),
        releaseBridgeA.methods.getBalance().call(),
        lockBridgeA.methods.nextNonce().call(),
        releaseBridgeB.methods.getBalance().call(),
        lockBridgeB.methods.getBalance().call(),
        lockBridgeB.methods.nextNonce().call(),
        accountsA.length ? web3A.eth.getBalance(accountsA[0]) : Promise.resolve("0"),
        accountsB.length ? web3B.eth.getBalance(accountsB[0]) : Promise.resolve("0"),
      ]);

    const fmt = (v, w) => parseFloat(w.utils.fromWei(v.toString(), "ether")).toFixed(4) + " ETH";

    document.getElementById("balLockA").textContent    = fmt(balLockA, web3A);
    document.getElementById("balReleaseA").textContent = fmt(balReleaseA, web3A);
    document.getElementById("nonceA").textContent      = nonceA.toString();
    document.getElementById("balReleaseB").textContent = fmt(balReleaseB, web3B);
    document.getElementById("balLockB").textContent    = fmt(balLockB, web3B);
    document.getElementById("nonceB").textContent      = nonceB.toString();
    document.getElementById("accBalA").textContent     = fmt(accBalA, web3A);
    document.getElementById("accBalB").textContent     = fmt(accBalB, web3B);
  } catch (err) {
    console.error("[UI] refreshBalances error:", err.message);
  }
}

// ---- 發送跨鏈交易 ----
async function sendTx() {
  const sender    = document.getElementById("senderSelect").value;
  const target    = document.getElementById("targetSelect").value;
  const amountEth = document.getElementById("amountInput").value;

  if (!sender || !target || !amountEth) {
    setStatus("error", "請填寫所有欄位");
    return;
  }

  const btn = document.getElementById("sendBtn");
  btn.disabled = true;

  const isAtoB  = direction === "AtoB";
  const web3Src = isAtoB ? web3A : web3B;
  const lockBridge = isAtoB ? lockBridgeA : lockBridgeB;
  const chainLabel = isAtoB ? "Chain A" : "Chain B";

  setStatus("pending", `<span class="spinner"></span> 正在發送交易至 ${chainLabel}...`);

  const amount = web3Src.utils.toWei(amountEth, "ether");
  const t0 = Date.now();

  try {
    const tx = await lockBridge.methods
      .lockAndBridge(target)
      .send({ from: sender, value: amount, gas: 200000 });

    const latency = Date.now() - t0;

    let requestId = "—", nonce = "—";
    const logs = tx.events?.CrossChainRequest?.returnValues;
    if (logs) {
      requestId = logs.requestId || "—";
      nonce     = logs.nonce?.toString() || "—";
    }

    txHistory.unshift({
      index: txHistory.length + 1,
      direction,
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
      `交易成功！[${isAtoB ? "A→B" : "B→A"}] TxHash: ${tx.transactionHash.slice(0,16)}... | 延遲: ${latency}ms`
    );
    renderTable();
    await refreshBalances();
  } catch (err) {
    txHistory.unshift({
      index: txHistory.length + 1,
      direction,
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
    tbody.innerHTML = '<tr><td colspan="9" class="empty-state">尚無交易記錄</td></tr>';
    return;
  }
  tbody.innerHTML = txHistory.map(r => {
    const dirPill = r.direction === "AtoB"
      ? '<span class="dir-pill-atob">A→B</span>'
      : '<span class="dir-pill-btoa">B→A</span>';
    return `
    <tr>
      <td>${r.index}</td>
      <td>${dirPill}</td>
      <td>${r.nonce}</td>
      <td><span class="status-pill pill-${r.status}">${r.status}</span></td>
      <td class="hash">${r.sender.slice(0,8)}...${r.sender.slice(-4)}</td>
      <td class="hash">${r.target.slice(0,8)}...${r.target.slice(-4)}</td>
      <td>${r.amount} ETH</td>
      <td class="hash">${r.txHash !== "—" ? r.txHash.slice(0,16) + "..." : "—"}</td>
      <td>${r.timestamp}</td>
    </tr>`;
  }).join("");
}

function setStatus(type, html) {
  const bar = document.getElementById("statusBar");
  const txt = document.getElementById("statusText");
  bar.className = `status-bar status-${type}`;
  txt.innerHTML = html;
}

// 啟動
window.addEventListener("DOMContentLoaded", init);
