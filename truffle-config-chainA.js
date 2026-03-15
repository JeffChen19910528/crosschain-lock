module.exports = {
  networks: {
    chainA: {
      host: "127.0.0.1",
      port: 8545,
      network_id: "*",
      gas: 6000000,
    },
  },
  contracts_directory: "./contracts/ChainA",
  contracts_build_directory: "./build/chainA",
  compilers: {
    solc: { version: "0.8.20" },
  },
};
