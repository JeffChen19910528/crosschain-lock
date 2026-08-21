/**
 * stress-test/lib/rpcClient.js — 低階連線輔助
 * 直呼 Hardhat JSON-RPC（evm_setAutomine / hardhat_mine 等 Web3 未封裝的方法），
 * 並提供連線錯誤判斷與 gasPrice 重試，避免壓力測試因短暫網路抖動整個崩潰。
 */
const { STRESS } = require("../../config/network");

async function hardhatRpc(url, method, params = []) {
  const res = await fetch(url, {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(`hardhatRpc(${method}): ${json.error.message}`);
  return json.result;
}

function isConnErr(err) {
  const msg = err?.message || "";
  return err?.code === "ECONNRESET" || err?.type === "system" ||
    msg.includes("ECONNRESET") || msg.includes("socket hang up") ||
    msg.includes("ECONNREFUSED");
}

async function getGasPriceWithRetry(web3Src, maxRetry = STRESS.GAS_PRICE_RETRY_MAX) {
  for (let i = 0; i < maxRetry; i++) {
    try {
      return BigInt(await web3Src.eth.getGasPrice());
    } catch (err) {
      if (isConnErr(err) && i < maxRetry - 1) {
        await new Promise(r => setTimeout(r, STRESS.GAS_PRICE_RETRY_BACKOFF_MS * (i + 1)));
        continue;
      }
      throw err;
    }
  }
}

module.exports = { hardhatRpc, isConnErr, getGasPriceWithRetry };
