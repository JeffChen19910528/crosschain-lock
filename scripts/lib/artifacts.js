/**
 * scripts/lib/artifacts.js — 讀取已部署合約 artifact 的共用邏輯
 */
const fs = require("fs");
const path = require("path");
const { Interface } = require("ethers");

const cache = new Map(); // 檔案路徑 → { mtimeMs, value }，避免每次重新解析 ABI

/** 載入某條鏈上已部署的合約：{ address, iface, deployBlock } */
function loadDeployment(chain, contractName) {
  const file = path.join(chain.buildDir, `${contractName}.json`);
  if (!fs.existsSync(file)) {
    throw new Error(`${file} not found — run scripts/start-chains.sh first`);
  }
  const { mtimeMs } = fs.statSync(file);
  const hit = cache.get(file);
  if (hit?.mtimeMs === mtimeMs) return hit.value;

  const artifact = JSON.parse(fs.readFileSync(file, "utf8"));
  const deployment = artifact.networks?.[String(chain.chainId)];
  if (!deployment) {
    throw new Error(`${contractName} is not deployed on chainId ${chain.chainId} — redeploy`);
  }
  const value = {
    address: deployment.address,
    deployBlock: deployment.blockNumber,
    iface: new Interface(artifact.abi),
  };
  cache.set(file, { mtimeMs, value });
  return value;
}

module.exports = { loadDeployment };
