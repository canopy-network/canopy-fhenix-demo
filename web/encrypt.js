import { Encryptable } from '@cofhe/sdk';
import { createCofheClient, createCofheConfig } from '@cofhe/sdk/web';
import { arbSepolia } from '@cofhe/sdk/chains';
import { createPublicClient, createWalletClient, http } from 'viem';
import { arbitrumSepolia } from 'viem/chains';

export async function encryptBid(value, account, contract, onProgress) {
  if (!/^\d{1,20}$/.test(value) || BigInt(value) >= 2n ** 64n) {
    throw Error('Enter a whole number from 0 to 18446744073709551615.');
  }
  const transport = http('https://sepolia-rollup.arbitrum.io/rpc');
  const publicClient = createPublicClient({ chain: arbitrumSepolia, transport });
  if ((await publicClient.getChainId()) !== arbSepolia.id) throw Error('Unexpected EVM network.');
  const walletClient = createWalletClient({ account, chain: arbitrumSepolia, transport });
  const client = createCofheClient(
    createCofheConfig({
      supportedChains: [arbSepolia],
      fheKeyStorage: null,
      tfheThreads: 2,
    }),
  );
  await client.connect(publicClient, walletClient);
  const steps = ['initTfhe', 'fetchKeys', 'pack', 'prove', 'verify'];
  const labels = ['Loading browser encryption', 'Fetching encryption keys', 'Packing the score',
    'Generating the proof', 'Verifying the ciphertext'];
  const [handle, proof] = await client
    .encryptInputs([Encryptable.uint64(BigInt(value))])
    .setConsumingContract(contract)
    .onStep((step, context) => {
      const index = steps.indexOf(step);
      if (index >= 0 && context?.isStart) {
        const left = steps.length - index;
        onProgress?.(labels[index] + ' · ' + left + (left === 1 ? ' stage left' : ' stages left'));
      }
    })
    .execute();
  return { handle, proof };
}
