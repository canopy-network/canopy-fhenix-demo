// The test network installs the CoFHE mock contracts. The public build uses hardhat.config.js.
require('@cofhe/hardhat-plugin');
module.exports = {
  ...require('./hardhat.config.js'),
  paths: { artifacts: './.cache/test-artifacts', cache: './.cache/test-contracts' },
};
