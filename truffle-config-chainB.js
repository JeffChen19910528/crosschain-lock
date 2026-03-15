module.exports = {
  networks: {
    chainB: {
      host: "127.0.0.1",
      port: 8546,
      network_id: "*",
      gas: 6000000,
    },
  },
  contracts_directory: "./contracts/ChainB",
  contracts_build_directory: "./build/chainB",
  compilers: {
    solc: { version: "0.8.20" },
  },
};
