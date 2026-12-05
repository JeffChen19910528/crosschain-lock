/**
 * deploy.js — 部署兩條鏈的合約（雙向橋接）
 * 用法：npx hardhat compile && node scripts/deploy.js
 *
 * 每條鏈各部署 LockBridge（鎖定端）與 ReleaseBridge（釋放端，預存資金）。
 * 部署前會驗證 chainId 與節點類型，避免誤部署到佔用同一埠號的其他服務。
 */
const fs   = require("fs");
const path = require("path");
const { Interface, parseEther, formatEther, concat } = require("ethers");
const { createRpc, toHex } = require("./lib/rpc");
const { CHAIN_A, CHAIN_B, CONTRACT, ORACLE_ACCOUNT_INDEX, ROOT_DIR } = require("../config/network");

const SOURCES = { LockBridge: "ChainA", ReleaseBridge: "ChainB" };

function readCompiled(name) {
  const file = path.join(ROOT_DIR, "artifacts/contracts", SOURCES[name], `${name}.sol`, `${name}.json`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

async function verifyChain(chain) {
  const rpc = createRpc(chain.httpUrl);
  const [chainId, client] = await rpc.batch([["eth_chainId"], ["web3_clientVersion"]]);
  if (Number(chainId) !== chain.chainId || !/hardhat/i.test(client)) {
    throw new Error(
      `${rpc.url} is not the expected ${chain.name} test node ` +
      `(chainId=${Number(chainId)}, client=${client}; expected Hardhat chainId=${chain.chainId}). Refusing to deploy.`
    );
  }
  return rpc;
}

async function deployContract(rpc, chain, deployer, name, args) {
  const { abi, bytecode } = readCompiled(name);
  const data = concat([bytecode, new Interface(abi).encodeDeploy(args)]);
  const hash = await rpc.call("eth_sendTransaction", [{ from: deployer, data }]);
  const receipt = await rpc.waitReceipt(hash);
  const artifact = {
    contractName: name,
    abi,
    networks: {
      [chain.chainId]: {
        address: receipt.contractAddress,
        transactionHash: hash,
        blockNumber: Number(receipt.blockNumber),
      },
    },
  };
  fs.writeFileSync(path.join(chain.buildDir, `${name}.json`), JSON.stringify(artifact, null, 2));
  console.log(`[Deploy] ${chain.name} ${name} → ${receipt.contractAddress}`);
  return receipt.contractAddress;
}

async function deployChain(rpc, chain) {
  const accounts = await rpc.call("eth_accounts");
  const deployer = accounts[0];
  const oracle = accounts[ORACLE_ACCOUNT_INDEX];
  if (!oracle) throw new Error(`Node exposes only ${accounts.length} accounts`);

  fs.mkdirSync(chain.buildDir, { recursive: true });
  console.log(`\n[Deploy] ${chain.name} (${rpc.url}) oracle=${oracle}`);
  await deployContract(rpc, chain, deployer, "LockBridge", [oracle]);
  const release = await deployContract(rpc, chain, deployer, "ReleaseBridge", [oracle]);

  const hash = await rpc.call("eth_sendTransaction", [
    { from: deployer, to: release, value: toHex(parseEther(CONTRACT.BRIDGE_FUNDING_ETH)) },
  ]);
  await rpc.waitReceipt(hash);
  const balance = await rpc.call("eth_getBalance", [release, "latest"]);
  console.log(`[Deploy] ${chain.name} ReleaseBridge balance: ${formatEther(balance)} ETH`);
}

async function main() {
  const chains = [CHAIN_A, CHAIN_B];
  // 先驗證兩條鏈，任一不符就完全不送任何交易
  const clients = [];
  for (const chain of chains) clients.push(await verifyChain(chain));
  for (let i = 0; i < chains.length; i++) await deployChain(clients[i], chains[i]);
  console.log("\n[Deploy] Deployment complete (bidirectional)");
}

main().catch(err => {
  console.error("[Deploy] Error:", err.message);
  process.exit(1);
});
