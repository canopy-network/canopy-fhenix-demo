// Reconstruct the payout from the two chains. This also works after a relayer restart.
const { payoutMemo, payoutConfirmations } = require('./bridge.cjs');
const { confirmsRound } = require('./rounds.cjs');
const { hexlify } = require('ethers');

function settlementPolicy(memo) {
  if (memo === payoutMemo) return 'five-confirmations';
  if (memo === 'Demo payout on EVM confirmation') return 'confirmed';
  if (!memo) return 'finalized';
  return 'unknown';
}

async function findSettlement(cfg, source, escrow) {
  const post = async (route, query) => {
    const response = await fetch(new URL('/v1/query/' + route, cfg.canopyRpc), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(query), signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw Error('Canopy receipt query failed (' + response.status + ').');
    return response.json();
  };
  const winner = Buffer.from(escrow.winner, 'base64').toString('hex');
  const finalizedBlock = Buffer.from(escrow.finalizedBlock, 'base64').toString('hex');
  let pageNumber = 1;
  for (;;) {
    const page = await post('txs-by-sender', {
      address: cfg.players.relay.slice(2), pageNumber, perPage: 50,
    });
    const match = page.results?.find(tx => {
      const msg = tx.transaction?.msg;
      return tx.messageType === 'settleAuction' && msg?.source === source.slice(2).toLowerCase()
        && msg.winner === winner && msg.finalizedBlock === finalizedBlock;
    });
    if (match) {
      const tx = await post('tx-by-hash', { hash: match.txHash });
      if (!tx.committed || tx.txHash !== match.txHash) throw Error('Awaiting Canopy transaction index.');
      const height = Number(tx.height);
      const latest = await post('height', {});
      if (Number(latest.height) <= height) throw Error('Awaiting the post-settlement Canopy snapshot.');
      async function balance(at) {
        const account = await post('account', { address: winner, height: at });
        if (!Number.isSafeInteger(account.amount) || account.amount < 0) throw Error('Unexpected Canopy balance.');
        return { queryHeight: at, microCNPY: String(account.amount) };
      }
      // Canopy's historical state at H is the state used to execute block H.
      const [before, after] = await Promise.all([balance(height), balance(height + 1)]);
      return { transactionHash: tx.txHash, blockHeight: height, settlementPolicy: settlementPolicy(tx.transaction.memo), recipient: '0x' + winner,
        relayerFeeMicroCNPY: String(tx.transaction.fee), before, after };
    }
    if (pageNumber >= page.totalPages || !page.results?.length) throw Error('Awaiting indexed Canopy settlement.');
    pageNumber++;
  }
}

async function payoutReceipt({ config, source, contract, provider, ledger, roundId }, openingHash) {
  const escrow = await ledger.state();
  if (escrow?.status !== 'SETTLED') throw Error('Awaiting committed Canopy payout.');
  const resultBlock = hexlify(Buffer.from(escrow.finalizedBlock, 'base64'));
  const winner = hexlify(Buffer.from(escrow.winner, 'base64'));
  const [deployment, block, settlement] = await Promise.all([
    provider.getTransactionReceipt(openingHash), provider.getBlock(resultBlock),
    findSettlement(config, source, escrow),
  ]);
  const address = await contract.getAddress();
  const policy = settlement.settlementPolicy;
  const proof = {
    evmChainId: String((await provider.getNetwork()).chainId),
    auction: address, ...(roundId ? { roundId, creationHash: openingHash } : { deploymentHash: openingHash }),
    ...(policy === 'five-confirmations' ? { requiredConfirmations: payoutConfirmations } : {}),
    settlementPolicy: policy, resultBlock, resultBlockNumber: block?.number ?? null,
    potMicroCNPY: String(2n * BigInt(escrow.terms.stake)), canopy: settlement,
  };
  if (policy !== 'finalized' && (!block || (await provider.getBlock(block.number))?.hash !== resultBlock)) {
    return { ...proof, evmEvidence: 'The recorded result block could not be verified on the current EVM chain.' };
  }
  const validOpening = roundId ? confirmsRound(contract, roundId, deployment)
    : deployment?.contractAddress?.toLowerCase() === address.toLowerCase();
  if (!validOpening || !block || deployment.blockNumber > block.number) {
    throw Error('Could not verify the round opening and result block.');
  }
  const filter = roundId ? contract.filters.Result(roundId, winner) : contract.filters.Result(winner);
  for (let end = block.number; end >= deployment.blockNumber;) {
    const start = Math.max(end - 1999, deployment.blockNumber);
    const events = await contract.queryFilter(filter, start, end);
    if (events.length) {
      const event = events[0];
      return {
        ...proof, winnerPublicationHash: event.transactionHash, publicationBlock: event.blockNumber,
        ...(policy === 'finalized' ? { finalizedBlock: resultBlock, finalizedBlockNumber: block.number } : {}),
      };
    }
    end = start - 1;
  }
  throw Error('Awaiting the winner publication in the EVM result logs.');
}

module.exports = { payoutReceipt };
