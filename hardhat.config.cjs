const hardhatEthers = require("@nomicfoundation/hardhat-ethers").default;

/** Hardhat 3 config. Run via --config hardhat.config.cjs (see package.json). */
module.exports = {
  plugins: [hardhatEthers],
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
      evmVersion: "cancun",
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    artifacts: "./artifacts",
    cache: "./cache",
  },
};
