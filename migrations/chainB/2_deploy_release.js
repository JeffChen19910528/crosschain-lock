const ReleaseBridge = artifacts.require("ReleaseBridge");
module.exports = async function (deployer, network, accounts) {
  // oracle 地址使用部署帳號（第一個 account）
  await deployer.deploy(ReleaseBridge, accounts[0]);
};
