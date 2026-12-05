const { CHAIN_A } = require("./config/network");

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.20",
    settings: { optimizer: { enabled: true, runs: 200 } },
  },
  networks: {
    // `hardhat node` 使用這個網路；兩條鏈以 CHAIN_ID 區分，避免簽章交易跨鏈重放
    hardhat: {
      chainId: Number(process.env.CHAIN_ID || CHAIN_A.chainId),
    },
  },
};
