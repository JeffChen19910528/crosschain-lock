/**
 * Cross-Chain Lab — 前端邏輯（雙向跨鏈）
 * 僅呼叫本機 UI server 的 /api/*；所有動態內容以 textContent 寫入（避免 XSS）。
 */
let state = null;
const txHistory = [];
let direction = "AtoB"; // "AtoB" 或 "BtoA"

const $ = (id) => document.getElementById(id);
const eth = (v) => Number(v).toFixed(4) + " ETH";
const short = (s, head = 8, tail = 4) => `${s.slice(0, head)}...${s.slice(-tail)}`;

async function api(url, body) {
  const res = await fetch(url, body && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// ---- 初始化 ----
async function init() {
  $("dirBtnAtoB").addEventListener("click", () => setDirection("AtoB"));
  $("dirBtnBtoA").addEventListener("click", () => setDirection("BtoA"));
  $("sendBtn").addEventListener("click", sendTx);
  $("refreshBtn").addEventListener("click", refresh);
  try {
    state = await api("/api/state");
    populateSelects();
    renderState();
    setStatus("idle", "就緒，等待操作...");
  } catch (err) {
    setStatus("error", `初始化失敗：${err.message}`);
    ["addrLockA", "addrReleaseA", "addrReleaseB", "addrLockB"].forEach(id => { $(id).textContent = "連線失敗"; });
  }
}

async function refresh() {
  try {
    const first = !state;
    state = await api("/api/state");
    if (first) populateSelects();
    renderState();
  } catch (err) {
    setStatus("error", `刷新失敗：${err.message}`);
  }
}

function renderState() {
  for (const k of ["A", "B"]) {
    const c = state[k];
    $(`addrLock${k}`).textContent    = c.lockAddress;
    $(`addrRelease${k}`).textContent = c.releaseAddress;
    $(`balLock${k}`).textContent     = eth(c.lockBalance);
    $(`balRelease${k}`).textContent  = eth(c.releaseBalance);
    $(`nonce${k}`).textContent       = c.nonce;
    $(`accBal${k}`).textContent      = eth(c.accountBalance);
  }
}

// ---- 方向切換 ----
function setDirection(dir) {
  direction = dir;
  $("dirBtnAtoB").className = dir === "AtoB" ? "dir-btn active-a" : "dir-btn";
  $("dirBtnBtoA").className = dir === "BtoA" ? "dir-btn active-b" : "dir-btn";
  if (state) populateSelects();
}

function populateSelects() {
  const [src, dst] = direction === "AtoB" ? ["A", "B"] : ["B", "A"];
  $("labelSender").textContent = `發送帳號 (Chain ${src})`;
  $("labelTarget").textContent = `目標地址 (Chain ${dst})`;
  for (const [id, key] of [["senderSelect", src], ["targetSelect", dst]]) {
    $(id).replaceChildren(...state[key].accounts.map((a, i) => {
      const option = el("option", `account[${i}] ${short(a, 8, 6)}`);
      option.value = String(i);
      return option;
    }));
  }
}

// ---- 發送跨鏈交易 ----
async function sendTx() {
  if (!state) return setStatus("error", "尚未連線");
  const amountEth = $("amountInput").value.trim();
  if (!amountEth) return setStatus("error", "請填寫所有欄位");

  const request = {
    direction, amountEth,
    senderIndex: Number($("senderSelect").value),
    targetIndex: Number($("targetSelect").value),
  };
  const [src, dst] = direction === "AtoB" ? ["A", "B"] : ["B", "A"];
  const record = {
    index: txHistory.length + 1, direction, amount: amountEth,
    sender: state[src].accounts[request.senderIndex],
    target: state[dst].accounts[request.targetIndex],
    nonce: "—", txHash: "—", status: "failed",
    timestamp: new Date().toLocaleString("zh-TW"),
  };

  $("sendBtn").disabled = true;
  setStatus("pending", `正在發送交易至 Chain ${src}...`);
  const t0 = Date.now();
  try {
    const res = await api("/api/bridge", request);
    Object.assign(record, { status: "success", txHash: res.txHash, nonce: res.nonce ?? "—" });
    setStatus("success", `交易成功！TxHash: ${res.txHash.slice(0, 16)}... | 延遲: ${Date.now() - t0}ms`);
  } catch (err) {
    setStatus("error", `交易失敗：${err.message.slice(0, 100)}`);
  } finally {
    $("sendBtn").disabled = false;
    txHistory.unshift(record);
    renderTable();
    if (record.status === "success") await refresh();
  }
}

function renderRow(r) {
  const row = el("tr");
  const cell = (child, className) => {
    const td = el("td", undefined, className);
    td.append(child);
    row.append(td);
  };
  const isAtoB = r.direction === "AtoB";
  cell(String(r.index));
  cell(el("span", isAtoB ? "A→B" : "B→A", isAtoB ? "dir-pill-atob" : "dir-pill-btoa"));
  cell(r.nonce);
  cell(el("span", r.status, `status-pill pill-${r.status}`));
  cell(short(r.sender), "hash");
  cell(short(r.target), "hash");
  cell(`${r.amount} ETH`);
  cell(r.txHash === "—" ? "—" : r.txHash.slice(0, 16) + "...", "hash");
  cell(r.timestamp);
  return row;
}

function renderTable() {
  if (txHistory.length) $("txTableBody").replaceChildren(...txHistory.map(renderRow));
}

function setStatus(type, message) {
  $("statusBar").className = `status-bar status-${type}`;
  $("statusText").textContent = message;
}

// 啟動
window.addEventListener("DOMContentLoaded", init);
