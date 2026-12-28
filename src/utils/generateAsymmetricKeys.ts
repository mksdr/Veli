import sodium from "libsodium-wrappers-sumo";
import { generateIdentity } from "./pqcKeys";

export interface AsymmetricKeyPair {
  publicKey: string;
  privateKey: string;
}

export const generateAsymmetricKeys = async (): Promise<AsymmetricKeyPair> => {
  await sodium.ready;
  return generateIdentity(sodium);
};
