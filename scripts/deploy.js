/**
 * deploy.js — 使用 Hardhat + ethers.js 部署兩條鏈的合約（雙向橋接）
 * 用法：node scripts/deploy.js
 *
 * 部署結果：
 *   Chain A: LockBridge (A→B 鎖定) + ReleaseBridge (B→A 釋放)
 *   Chain B: ReleaseBridge (A→B 釋放) + LockBridge (B→A 鎖定)
 */
const { ethers } = require("hardhat");
const fs   = require("fs");
const path = require("path");
const { CHAIN_A, CHAIN_B, CONTRACT } = require("../config/network");

// Truffle-compatible artifact 格式
function buildArtifact(contractName, abi, bytecode, networkId, address, txHash) {
  return {
    contractName,
    abi,
    bytecode,
    networks: {
      [networkId]: {
        address,
        transactionHash: txHash,
      },
    },
  };
}

async function deployTo(rpcUrl, networkId, contractName, artifactDir, constructorArgs = []) {
  console.log(`\n[Deploy] ${contractName} → ${rpcUrl} (networkId ${networkId})`);

  const artifactPath = path.join(
    __dirname, "../artifacts/contracts",
    artifactDir,
    `${contractName}.sol`,
    `${contractName}.json`
  );
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const signer   = await provider.getSigner();

  const factory  = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
  const contract = await factory.deploy(...constructorArgs);
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  const txHash  = contract.deploymentTransaction()?.hash ?? "";
  console.log(`[Deploy] ${contractName} deployed at: ${address}`);
  console.log(`[Deploy] TxHash: ${txHash}`);

  return { address, txHash, abi: artifact.abi, bytecode: artifact.bytecode };
}

async function fundReleaseBridge(rpcUrl, address, amountEth) {
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const signer   = await provider.getSigner();
  const tx = await signer.sendTransaction({
    to: address,
    value: ethers.parseEther(amountEth),
  });
  await tx.wait();
  const bal = await provider.getBalance(address);
  console.log(`[Deploy] ReleaseBridge balance: ${ethers.formatEther(bal)} ETH`);
}

async function main() {
  const CHAIN_A_URL = CHAIN_A.httpUrl;
  const CHAIN_B_URL = CHAIN_B.httpUrl;
  const BUILD_A     = CHAIN_A.buildDir;
  const BUILD_B     = CHAIN_B.buildDir;

  fs.mkdirSync(BUILD_A, { recursive: true });
  fs.mkdirSync(BUILD_B, { recursive: true });

  const provA  = new ethers.JsonRpcProvider(CHAIN_A_URL);
  const provB  = new ethers.JsonRpcProvider(CHAIN_B_URL);
  const netIdA = (await provA.getNetwork()).chainId.toString();
  const netIdB = (await provB.getNetwork()).chainId.toString();
  console.log(`[Deploy] Chain A networkId: ${netIdA}`);
  console.log(`[Deploy] Chain B networkId: ${netIdB}`);

  // Oracle 帳號：各鏈的 account[0]
  const oracleAddrA = await (await provA.getSigner()).getAddress();
  const oracleAddrB = await (await provB.getSigner()).getAddress();
  console.log(`[Deploy] Oracle Chain A: ${oracleAddrA}`);
  console.log(`[Deploy] Oracle Chain B: ${oracleAddrB}`);

  // ── Chain A ──────────────────────────────────────────────────
  // LockBridge on A (A→B 方向：鎖定端)
  const lockA = await deployTo(CHAIN_A_URL, netIdA, "LockBridge", "ChainA");
  fs.writeFileSync(
    path.join(BUILD_A, "LockBridge.json"),
    JSON.stringify(buildArtifact("LockBridge", lockA.abi, lockA.bytecode, netIdA, lockA.address, lockA.txHash), null, 2)
  );

  // ReleaseBridge on A (B→A 方向：釋放端)，oracle = Chain A account[0]
  const releaseA = await deployTo(CHAIN_A_URL, netIdA, "ReleaseBridge", "ChainB", [oracleAddrA]);
  fs.writeFileSync(
    path.join(BUILD_A, "ReleaseBridge.json"),
    JSON.stringify(buildArtifact("ReleaseBridge", releaseA.abi, releaseA.bytecode, netIdA, releaseA.address, releaseA.txHash), null, 2)
  );

  // ── Chain B ──────────────────────────────────────────────────
  // ReleaseBridge on B (A→B 方向：釋放端)，oracle = Chain B account[0]
  const releaseB = await deployTo(CHAIN_B_URL, netIdB, "ReleaseBridge", "ChainB", [oracleAddrB]);
  fs.writeFileSync(
    path.join(BUILD_B, "ReleaseBridge.json"),
    JSON.stringify(buildArtifact("ReleaseBridge", releaseB.abi, releaseB.bytecode, netIdB, releaseB.address, releaseB.txHash), null, 2)
  );

  // LockBridge on B (B→A 方向：鎖定端)
  const lockB = await deployTo(CHAIN_B_URL, netIdB, "LockBridge", "ChainA");
  fs.writeFileSync(
    path.join(BUILD_B, "LockBridge.json"),
    JSON.stringify(buildArtifact("LockBridge", lockB.abi, lockB.bytecode, netIdB, lockB.address, lockB.txHash), null, 2)
  );

  // ── 預存橋接資金 ─────────────────────────────────────────────
  console.log(`\n[Deploy] Funding ReleaseBridge on Chain B with ${CONTRACT.BRIDGE_FUNDING_ETH} ETH...`);
  await fundReleaseBridge(CHAIN_B_URL, releaseB.address, CONTRACT.BRIDGE_FUNDING_ETH);

  console.log(`\n[Deploy] Funding ReleaseBridge on Chain A with ${CONTRACT.BRIDGE_FUNDING_ETH} ETH...`);
  await fundReleaseBridge(CHAIN_A_URL, releaseA.address, CONTRACT.BRIDGE_FUNDING_ETH);

  console.log("\n==========================================");
  console.log(" Deployment Complete! (Bidirectional)");
  console.log(` LockBridge    (Chain A): ${lockA.address}   ← A→B 鎖定`);
  console.log(` ReleaseBridge (Chain A): ${releaseA.address}   ← B→A 釋放`);
  console.log(` ReleaseBridge (Chain B): ${releaseB.address}   ← A→B 釋放`);
  console.log(` LockBridge    (Chain B): ${lockB.address}   ← B→A 鎖定`);
  console.log("==========================================\n");
}

main().catch(err => {
  console.error("[Deploy] Error:", err.message);
  process.exit(1);
});
