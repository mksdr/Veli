import sodium from "libsodium-wrappers-sumo";
import { exportPublicKey } from "./pqcKeys";

export const computePublicKey = async (privateKey: string): Promise<string> => {
  await sodium.ready;
  return exportPublicKey(sodium, privateKey);
};
