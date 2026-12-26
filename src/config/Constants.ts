import packageInfo from "../../package.json";

export const currentVersion = packageInfo.version;
export const MAX_FILE_SIZE = 1024 * 1024 * 1024;
export { CHUNK_SIZE } from "../utils/fileFormat";
