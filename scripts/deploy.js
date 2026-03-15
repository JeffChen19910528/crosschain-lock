/**
 * deploy.js — 使用 Hardhat + ethers.js 部署兩條鏈的合約
 * 用法：node scripts/deploy.js
 * 產出：build/chainA/LockBridge.json, build/chainB/ReleaseBridge.json
 */
const { ethers } = require("hardhat");
const fs   = require("fs");
const path = require("path");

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

async function deployTo(rpcUrl, networkId, contractName, constructorArgs = []) {
  console.log(`\n[Deploy] ${contractName} → ${rpcUrl} (networkId ${networkId})`);

  // 動態載入 artifact
  const artifactPath = path.join(
    __dirname, "../artifacts/contracts",
    contractName === "LockBridge"    ? "ChainA" : "ChainB",
    `${contractName}.sol`,
    `${contractName}.json`
  );
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const signer   = await provider.getSigner();

  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
  const contract = await factory.deploy(...constructorArgs);
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  const txHash  = contract.deploymentTransaction()?.hash ?? "";
  console.log(`[Deploy] ${contractName} deployed at: ${address}`);
  console.log(`[Deploy] TxHash: ${txHash}`);

  return { address, txHash, abi: artifact.abi, bytecode: artifact.bytecode };
}

async function main() {
  const CHAIN_A_URL  = "http://127.0.0.1:8545";
  const CHAIN_B_URL  = "http://127.0.0.1:8546";
  const BUILD_A      = path.join(__dirname, "../build/chainA");
  const BUILD_B      = path.join(__dirname, "../build/chainB");

  fs.mkdirSync(BUILD_A, { recursive: true });
  fs.mkdirSync(BUILD_B, { recursive: true });

  // 先取得兩條鏈的 networkId
  const provA = new ethers.JsonRpcProvider(CHAIN_A_URL);
  const provB = new ethers.JsonRpcProvider(CHAIN_B_URL);
  const netA  = await provA.getNetwork();
  const netB  = await provB.getNetwork();
  const netIdA = netA.chainId.toString();
  const netIdB = netB.chainId.toString();
  console.log(`[Deploy] Chain A networkId: ${netIdA}`);
  console.log(`[Deploy] Chain B networkId: ${netIdB}`);

  // 取得 Chain B 的第一個帳號作為 oracle 地址
  const signerB  = await provB.getSigner();
  const oracleAddr = await signerB.getAddress();
  console.log(`[Deploy] Oracle address (Chain B account[0]): ${oracleAddr}`);

  // ---- 部署 LockBridge 到 Chain A ----
  const lockResult = await deployTo(CHAIN_A_URL, netIdA, "LockBridge");
  const lockArtifact = buildArtifact(
    "LockBridge", lockResult.abi, lockResult.bytecode,
    netIdA, lockResult.address, lockResult.txHash
  );
  fs.writeFileSync(
    path.join(BUILD_A, "LockBridge.json"),
    JSON.stringify(lockArtifact, null, 2)
  );
  console.log(`[Deploy] LockBridge artifact saved.`);

  // ---- 部署 ReleaseBridge 到 Chain B ----
  const releaseResult = await deployTo(CHAIN_B_URL, netIdB, "ReleaseBridge", [oracleAddr]);
  const releaseArtifact = buildArtifact(
    "ReleaseBridge", releaseResult.abi, releaseResult.bytecode,
    netIdB, releaseResult.address, releaseResult.txHash
  );
  fs.writeFileSync(
    path.join(BUILD_B, "ReleaseBridge.json"),
    JSON.stringify(releaseArtifact, null, 2)
  );
  console.log(`[Deploy] ReleaseBridge artifact saved.`);

  // ---- 預存 100 ETH 到 ReleaseBridge ----
  console.log(`\n[Deploy] Funding ReleaseBridge with 100 ETH...`);
  const releaseBridge = new ethers.Contract(
    releaseResult.address, releaseResult.abi, signerB
  );
  const fundTx = await signerB.sendTransaction({
    to: releaseResult.address,
    value: ethers.parseEther("100"),
  });
  await fundTx.wait();
  const bal = await provB.getBalance(releaseResult.address);
  console.log(`[Deploy] ReleaseBridge balance: ${ethers.formatEther(bal)} ETH`);

  console.log("\n==========================================");
  console.log(" Deployment Complete!");
  console.log(` LockBridge   (Chain A): ${lockResult.address}`);
  console.log(` ReleaseBridge (Chain B): ${releaseResult.address}`);
  console.log("==========================================\n");
}

main().catch(err => {
  console.error("[Deploy] Error:", err.message);
  process.exit(1);
});
