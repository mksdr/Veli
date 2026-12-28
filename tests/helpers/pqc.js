const sodium = require("libsodium-wrappers-sumo");
const { generateIdentity } = require("../../src/utils/pqcKeys.ts");

async function participants() {
  await sodium.ready;
  const sender = generateIdentity(sodium);
  const receiver = generateIdentity(sodium);
  return {
    encKeys: { publicKey: receiver.publicKey, privateKey: sender.privateKey },
    decKeys: { publicKey: sender.publicKey, privateKey: receiver.privateKey },
  };
}

module.exports = { participants };
