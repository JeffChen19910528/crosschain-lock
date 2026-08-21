/**
 * scripts/lib/artifacts.js — 讀取已部署合約 artifact 的共用邏輯
 * 原本「取 artifact.networks 最後一筆 address」的邏輯在
 * oracle.js / monitor.js / stress-test/sender.js 各自重複實作，統一收斂於此。
 */
const fs = require("fs");

function readArtifact(artifactPath) {
  return JSON.parse(fs.readFileSync(artifactPath, "utf8"));
}

function getDeployedAddress(artifact) {
  const networkIds = Object.keys(artifact.networks);
  if (networkIds.length === 0) {
    throw new Error("No deployed network found in artifact — run scripts/deploy.js first");
  }
  return artifact.networks[networkIds[networkIds.length - 1]].address;
}

function loadContract(artifactPath, web3Instance) {
  const artifact = readArtifact(artifactPath);
  const address = getDeployedAddress(artifact);
  return new web3Instance.eth.Contract(artifact.abi, address);
}

module.exports = { readArtifact, getDeployedAddress, loadContract };
