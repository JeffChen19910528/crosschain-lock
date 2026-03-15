const LockBridge = artifacts.require("LockBridge");
module.exports = function (deployer) {
  deployer.deploy(LockBridge);
};
