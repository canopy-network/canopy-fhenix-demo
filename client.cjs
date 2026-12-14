const { Encryptable } = require('@cofhe/sdk');

async function submitBid(contract, client, amount, roundId) {
  if (amount < 0n || amount >= 1n << 64n) throw new Error('Bid must fit a uint64');
  const [handle, proof] = await client.encryptInputs([Encryptable.uint64(amount)])
    .setConsumingContract(await contract.getAddress()).execute();
  return (await contract.bid(...(roundId ? [roundId] : []), handle, proof)).wait();
}

async function publishWinner(contract, client, roundId) {
  const handle = roundId ? (await contract.getRound(roundId)).secondWins : await contract.secondWins();
  const result = await client.decryptForTx(handle).withoutACP().execute();
  if (result.decryptedValue !== 0n && result.decryptedValue !== 1n) throw new Error('Invalid winner bit');
  return (await contract.publish(...(roundId ? [roundId] : []), result.decryptedValue === 1n, result.signature)).wait();
}

module.exports = { submitBid, publishWinner };
