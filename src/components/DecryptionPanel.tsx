import { useState, useEffect } from "react";
import { useRouter } from "next/router";
import { useDropzone } from "react-dropzone";
import FileWorkflow, { type EncryptionMethod } from "./FileWorkflow";
import { getTranslations as t } from "../../locales";
import { formatName } from "../helpers/formatName";
import { bodyOffset, encryptedChunkSize, identifyFile, readHeader, type FileFormat } from "../utils/fileFormat";
import { downloadStream } from "../utils/downloadStream";

let file: File | null = null,
  index: number | null = null,
  files: File[] = [],
  password: string | null | undefined,
  currFile = 0,
  numberOfFiles = 0,
  format: FileFormat | null = null,
  privateKey: string | null | undefined,
  publicKey: string | null | undefined;

let operationId: string | null = null,
  downloadUrl: string | null = null,
  nextFileTimer: ReturnType<typeof setTimeout> | undefined,
  pendingRequestId: string | null = null,
  releaseDownload: (() => void) | null = null;

const postToWorker = (
  worker: ServiceWorker | MessagePort | MessageEventSource | null,
  data: Record<string, unknown>,
  transfer: Transferable[] = [],
) => {
  if (!worker || !("postMessage" in worker)) {
    throw new Error("Service worker unavailable");
  }
  (worker as ServiceWorker).postMessage({ ...data, operationId }, transfer);
};

const cancelOperation = () => {
  releaseDownload?.();
  releaseDownload = null;
  pendingRequestId = null;
  clearTimeout(nextFileTimer);
  if (operationId && navigator.serviceWorker.controller) {
    postToWorker(navigator.serviceWorker.controller, { cmd: "cancelOperation" });
  }
  operationId = null;
  downloadUrl = null;
};

export interface DecryptionPanelProps {
  active?: boolean;
}

export default function DecryptionPanel({ active = true }: DecryptionPanelProps) {

  const [operationError, setOperationError] = useState(false);
  const [errorFile, setErrorFile] = useState<string | null>(null);
  const handleOperationError = () => {
    setErrorFile(files[currFile]?.name ?? null);
    cancelOperation();
    setOperationError(true);
    resetCurrFile();
    setIsDownloading(false);
    setIsTestingPassword(false);
    setIsTestingKeys(false);
    setIsCheckingFile(false);
  };

  const router = useRouter();

  const query = router.query;

  const [activeStep, setActiveStep] = useState(0);

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);

  const [currentFileIndex, setCurrentFileIndex] = useState(0);

  const [enteredPassword, setEnteredPassword] = useState<string | undefined>();

  const [legacy, setLegacy] = useState(false);
  const [decryptionMethod, setDecryptionMethod] = useState<EncryptionMethod>("secretKey");

  const [enteredPublicKey, setEnteredPublicKey] = useState<string | undefined>();

  const [enteredPrivateKey, setEnteredPrivateKey] = useState<string | undefined>();

  const [wrongPublicKey, setWrongPublicKey] = useState(false);

  const [wrongPrivateKey, setWrongPrivateKey] = useState(false);

  const [keysErrorMessage, setKeysErrorMessage] = useState<string | null>(null);

  const [badFile, setbadFile] = useState(false);

  const [oldVersion, setOldVersion] = useState(false);

  const [fileMixUp, setFileMixUp] = useState(false);

  const [wrongPassword, setWrongPassword] = useState(false);

  const [isCheckingFile, setIsCheckingFile] = useState(false);

  const [isTestingPassword, setIsTestingPassword] = useState(false);

  const [isTestingKeys, setIsTestingKeys] = useState(false);

  const [isDownloading, setIsDownloading] = useState(false);

  const [pkAlert, setPkAlert] = useState(false);

  const { getRootProps, isDragActive } = useDropzone({
    onDrop: (acceptedFiles) => {
      handleFilesInput(acceptedFiles);
    },
    noClick: true,
    noKeyboard: true,
    disabled: activeStep !== 0 || isCheckingFile || isTestingKeys || isTestingPassword || isDownloading,
  });

  const handleNext = () => {
    setActiveStep((prevActiveStep) => prevActiveStep + 1);
  };

  const handleBack = () => {
    setActiveStep((prevActiveStep) => prevActiveStep - 1);
    setWrongPassword(false);
    setWrongPublicKey(false);
    setWrongPrivateKey(false);
    setKeysErrorMessage(null);
    setIsTestingKeys(false);
    setIsTestingPassword(false);
  };

  const handleReset = () => {
    setErrorFile(null);
    cancelOperation();
    setOperationError(false);
    setIsDownloading(false);
    setIsTestingPassword(false);
    setIsTestingKeys(false);
    setIsCheckingFile(false);
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    password = null;
    setActiveStep(0);
    setSelectedFiles([]);
    setEnteredPassword(undefined);
    setWrongPassword(false);
    setbadFile(false);
    setOldVersion(false);
    setFileMixUp(false);
    setEnteredPublicKey(undefined);
    setEnteredPrivateKey(undefined);
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    privateKey = null;
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    publicKey = null;
    setWrongPublicKey(false);
    setWrongPrivateKey(false);
    setKeysErrorMessage(null);
    setPkAlert(false);
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    file = null;
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    index = null;
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    files = [];
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    numberOfFiles = 0;
    resetCurrFile();
    router.replace(router.pathname);
  };

  const resetCurrFile = () => {
    currFile = 0;
    setCurrentFileIndex(currFile);
  };

  const updateCurrFile = () => {
    currFile += 1;
    setCurrentFileIndex(currFile);
  };

  const resetFileErrors = () => {
    setbadFile(false);
    setOldVersion(false);
    setFileMixUp(false);
    resetCurrFile();
    format = null;
  };

  const handleFilesInput = (addedFiles: File[]) => {
    addedFiles = Array.from(addedFiles);
    if (files.length > 0) {
      files = files.concat(addedFiles);
      files = files.filter(
        (thing, idx, self) =>
          idx ===
          self.findIndex((t) => t.name === thing.name && t.size === thing.size)
      );
    } else {
      files = addedFiles;
    }
    setSelectedFiles(files);
    resetFileErrors();
  };

  const updateFilesInput = (fileIndex: number) => {
    files = [...files.slice(0, fileIndex), ...files.slice(fileIndex + 1)];
    setSelectedFiles(files);
    resetFileErrors();
  };

  const handlePasswordInput = (selectedPassword: string) => {
    setEnteredPassword(selectedPassword);
    password = selectedPassword;
    setWrongPassword(false);
  };

  const checkFiles = async () => {
    setOperationError(false);
    setErrorFile(null);
    resetFileErrors();
    setIsCheckingFile(true);
    numberOfFiles = files.length;
    try {
      for (const target of files) {
        const detected = await identifyFile(target);
        if (!detected || detected === "v1") {
          setErrorFile(target.name);
          if (detected === "v1") setOldVersion(true);
          else setbadFile(true);
          return;
        }
        if (format && format !== detected) {
          setFileMixUp(true);
          return;
        }
        format = detected;
      }
      if (!format) throw new Error("No files selected");
      setLegacy(format === "v2_asymmetric");
      setDecryptionMethod(format === "v2_symmetric" ? "secretKey" : "publicKey");
      setActiveStep(1);
    } catch {
      handleOperationError();
    } finally {
      setIsCheckingFile(false);
    }
  };

  const checkFilesTestQueue = () => {
    if (numberOfFiles > 1) {
      updateCurrFile();

      if (currFile <= numberOfFiles - 1) {
        testFilesDecryption();
      } else {
        setIsTestingKeys(false);
        setIsTestingPassword(false);
        handleNext();
        resetCurrFile();
      }
    }
  };

  const testFilesDecryption = () => {
    setErrorFile(null);
    setOperationError(false);
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    numberOfFiles = files.length;
    if (currFile <= numberOfFiles - 1) {
      testDecryption(files[currFile]);
    }
  };

  const decryptionRequest = async (target: File, mode: "test" | "derive") => {
    if (!format) throw new Error("Missing format");
    const fields = await readHeader(target, format);
    const start = bodyOffset[format];
    const size = encryptedChunkSize(format);
    const decFileBuff = mode === "test"
      ? await target.slice(start, start + size).arrayBuffer()
      : undefined;
    const credentials = format === "v2_symmetric"
      ? { cmd: mode === "test" ? "requestTestDecryption" : "requestDecryption", password }
      : { cmd: "requestDecKeyPair", privateKey, publicKey };
    return { ...credentials, ...fields, mode, decFileBuff };
  };

  const testDecryption = async (targetFile: File) => {
    setIsTestingPassword(format === "v2_symmetric");
    setIsTestingKeys(format !== "v2_symmetric");
    setWrongPassword(false);
    setKeysErrorMessage(null);
    setWrongPrivateKey(false);
    setWrongPublicKey(false);
    try {
      const reg = await navigator.serviceWorker.ready;
      const request = await decryptionRequest(targetFile, "test");
      postToWorker(reg.active, request, request.decFileBuff ? [request.decFileBuff] : []);
    } catch {
      handleOperationError();
    }
  };

  const handlePublicKeyInput = (selectedKey: string) => {
    setEnteredPublicKey(selectedKey);
    publicKey = selectedKey;
    setWrongPublicKey(false);
  };

  const handlePrivateKeyInput = (selectedKey: string) => {
    setEnteredPrivateKey(selectedKey);
    privateKey = selectedKey;
    setWrongPrivateKey(false);
  };

  const handleEncryptedFilesDownload = async () => {
    setIsDownloading(true);
    resetCurrFile();
    // eslint-disable-next-line react-hooks/globals -- This callback updates legacy processing state on user/worker events, never during render.
    numberOfFiles = selectedFiles.length;
    prepareFile();
  };

  const prepareFile = () => {
    const requestId = crypto.randomUUID();
    pendingRequestId = requestId;
    setOperationError(false);
    // send file name to sw
    const fileName = formatName(files[currFile].name);
    navigator.serviceWorker.ready.then((reg) => {
      if (pendingRequestId !== requestId) return;
      postToWorker(reg.active, { cmd: "prepareFileNameDec", fileName, requestId });
    }).catch(handleOperationError);
  };

  const kickOffDecryption = async () => {
    const currentOperation = operationId;
    if (currFile <= numberOfFiles - 1) {
      file = files[currFile];
      const currentFile = file;
      if (!currentFile || !downloadUrl) {
        handleOperationError();
        return;
      }
      releaseDownload?.();
      releaseDownload = downloadStream(downloadUrl);
      setIsDownloading(true);

      try {
        const reg = await navigator.serviceWorker.ready;
        const request = await decryptionRequest(currentFile, "derive");
        if (currentOperation === operationId) postToWorker(reg.active, request);
      } catch {
        if (currentOperation === operationId) handleOperationError();
      }
    }
  };

  const startDecryption = () => {
    const currentOperation = operationId;
    if (!format) return handleOperationError();
    const startIndex = bodyOffset[format];
    const size = encryptedChunkSize(format);

    file = files[currFile];
    const currentFile = file;

    navigator.serviceWorker.ready.then((reg) => {
      if (currentOperation !== operationId) return;
      if (!currentFile) {
        handleOperationError();
        return;
      }
      currentFile
        .slice(
          startIndex,
          startIndex + size
        )
        .arrayBuffer()
        .then((chunk) => {
          if (currentOperation !== operationId) return;
          index = startIndex + size;
          postToWorker(reg.active,
            { cmd: "decryptFirstChunk", chunk, last: index >= currentFile.size },
            [chunk]
          ); // transfer chunk ArrayBuffer to service worker
        }).catch(() => { if (currentOperation === operationId) handleOperationError(); });
    }).catch(() => { if (currentOperation === operationId) handleOperationError(); });
  };

  const continueDecryption = (e: MessageEvent) => {
    if (!format) return handleOperationError();
    const size = encryptedChunkSize(format);
    const currentOperation = operationId;
    file = files[currFile];
    const currentFile = file;

    navigator.serviceWorker.ready.then(() => {
      if (currentOperation !== operationId) return;
      if (!currentFile || index === null) {
        handleOperationError();
        return;
      }
      currentFile
        .slice(
          index,
          index + size
        )
        .arrayBuffer()
        .then((chunk) => {
          if (currentOperation !== operationId) return;
          if (index === null) {
            handleOperationError();
            return;
          }
          index += size;
          postToWorker(e.source,
            { cmd: "decryptRestOfChunks", chunk, last: index >= currentFile.size },
            [chunk]
          );
        }).catch(() => { if (currentOperation === operationId) handleOperationError(); });
    }).catch(() => { if (currentOperation === operationId) handleOperationError(); });
  };

  useEffect(() => {
    const queryPublicKey = Array.isArray(query.publicKey) ? query.publicKey[0] : query.publicKey;
    if (query.tab === "decryption" && queryPublicKey) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Apply public-key invitations from the router after hydration, preserving editable credential state.
      setEnteredPublicKey(queryPublicKey);
      publicKey = queryPublicKey;
      setPkAlert(true);
      setDecryptionMethod("publicKey");
    }
  }, [query.publicKey, query.tab]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!e.data || (e.data.kind && e.data.kind !== "decryption")) return;
      if (e.data.operationId && e.data.operationId !== operationId &&
          e.data.reply !== "filePreparedDec") return;
      switch (e.data.reply) {
        case "operationError":
          handleOperationError();
          break;
        case "wrongDecPrivateKey":
          setErrorFile(files[currFile]?.name ?? null);
          resetCurrFile();
          setWrongPrivateKey(true);
          setIsTestingKeys(false);
          break;

        case "wrongDecPublicKey":
          setErrorFile(files[currFile]?.name ?? null);
          resetCurrFile();
          setWrongPublicKey(true);
          setIsTestingKeys(false);
          break;

        case "wrongDecKeys":
          setErrorFile(files[currFile]?.name ?? null);
          resetCurrFile();
          setWrongPublicKey(true);
          setWrongPrivateKey(true);
          setIsTestingKeys(false);
          break;

        case "wrongDecKeyPair":
          setErrorFile(files[currFile]?.name ?? null);
          resetCurrFile();
          setKeysErrorMessage(t("invalid_key_pair"));
          setIsTestingKeys(false);
          break;

        case "wrongDecKeyInput":
          setErrorFile(files[currFile]?.name ?? null);
          resetCurrFile();
          setKeysErrorMessage(t("invalid_keys_input"));
          setIsTestingKeys(false);
          break;

        case "wrongPassword":
          setErrorFile(files[currFile]?.name ?? null);
          resetCurrFile();
          setWrongPassword(true);
          setIsTestingPassword(false);
          break;

        case "filePreparedDec":
          if (!pendingRequestId || (e.data.requestId && e.data.requestId !== pendingRequestId)) {
            (e.source as ServiceWorker | null)?.postMessage({ cmd: "cancelOperation", operationId: e.data.operationId });
            break;
          }
          pendingRequestId = null;
          operationId = e.data.operationId;
          downloadUrl = e.data.downloadUrl;
          kickOffDecryption();
          break;

        case "readyToDecrypt":
          if (numberOfFiles > 1) {
            checkFilesTestQueue();
          } else {
            setIsTestingKeys(false);
            setIsTestingPassword(false);
            handleNext();
            resetCurrFile();
          }
          break;

        case "decKeyPairGenerated":
        case "decKeysGenerated":
          startDecryption();
          break;

        case "continueDecryption":
          continueDecryption(e);
          break;

        case "decryptionFinished":
          if (numberOfFiles > 1) {
            updateCurrFile();
            file = null;
            index = null;
            if (currFile <= numberOfFiles - 1) {
              nextFileTimer = setTimeout(function () {
                prepareFile();
              }, 1000);
            } else {
              setIsDownloading(false);
              handleNext();
            }
          } else {
            setIsDownloading(false);
            handleNext();
          }
          break;
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      cancelOperation();
      file = null; files = []; password = null; privateKey = null; publicKey = null;
      currFile = 0; index = null;
      format = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <FileWorkflow
    direction="decrypt" legacy={legacy} active={active} step={activeStep} done={activeStep === 3}
    files={selectedFiles} onFiles={handleFilesInput} onRemove={updateFilesInput} onFileContinue={checkFiles}
    method={decryptionMethod} password={enteredPassword} onPassword={handlePasswordInput}
    publicKey={enteredPublicKey} privateKey={enteredPrivateKey} onPublicKey={handlePublicKeyInput} onPrivateKey={handlePrivateKeyInput}
    publicKeyError={wrongPublicKey} privateKeyError={wrongPrivateKey} keysError={keysErrorMessage}
    passwordError={wrongPassword} fileError={badFile ? t("file_not_encrypted_corrupted") : oldVersion ? t("old_version") : fileMixUp ? t("file_mixup") : null} operationError={operationError} errorFile={errorFile}
    checking={isCheckingFile} testing={isTestingPassword || isTestingKeys} processing={isDownloading} currentFile={currentFileIndex}
    onCredentialContinue={testFilesDecryption} onBack={handleBack} onReset={handleReset}
    rootProps={getRootProps()} isDragActive={isDragActive} publicKeyNotice={pkAlert}
    onExecute={handleEncryptedFilesDownload} onCancel={handleReset}
  />;
}
