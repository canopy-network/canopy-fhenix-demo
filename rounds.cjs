const { randomBytes, hexlify, ZeroAddress } = require('ethers');
const artifact = require('./artifacts/contracts/SealedRounds.sol/SealedRounds.json');

async function prepareRound(contract, operator, terms) {
  const salt = hexlify(randomBytes(32));
  const roundId = await contract.roundIdFor(operator, salt);
  const tx = await contract.createRound.populateTransaction(salt, ...terms);
  return { roundId, tx };
}

function confirmsRound(contract, roundId, receipt) {
  if (receipt?.status !== 1 || receipt.to?.toLowerCase() !== contract.target.toLowerCase()) return false;
  const event = contract.interface.getEvent('RoundCreated');
  return receipt.logs.some(log => {
    if (log.address.toLowerCase() !== contract.target.toLowerCase() || log.topics[0] !== event.topicHash) return false;
    const args = contract.interface.decodeEventLog(event, log.data, log.topics);
    return args.roundId === roundId && args.operator === receipt.from;
  });
}

async function readProgress(contract, roundId) {
  if (roundId) {
    const r = await contract.getRound(roundId);
    return { exists: r.operator !== ZeroAddress, active: r.active, submitted: r.submitted, winner: r.winner };
  }
  const [active, first, second, winner] = await Promise.all([
    contract.active(), contract.submitted(0), contract.submitted(1), contract.winner(),
  ]);
  return { exists: true, active, submitted: [first, second], winner };
}

async function verifySharedCode(provider, address) {
  if (address === ZeroAddress || (await provider.getCode(address)).toLowerCase() !== artifact.deployedBytecode.toLowerCase()) {
    throw Error('The configured shared auction does not match this build on Arbitrum Sepolia.');
  }
}

module.exports = { artifact, prepareRound, confirmsRound, readProgress, verifySharedCode };
