require("@nomicfoundation/hardhat-toolbox");
const { CHAIN_A, CHAIN_B } = require("./config/network");

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: "0.8.20",
  networks: {
    chainA: {
      url: CHAIN_A.httpUrl,
      chainId: CHAIN_A.chainId,
    },
    chainB: {
      url: CHAIN_B.httpUrl,
      chainId: CHAIN_B.chainId,
    },
  },
};
