import { useRef, useState, useEffect } from "react";
import { useRouter } from "next/router";
import { useDropzone } from "react-dropzone";
import sodium from "libsodium-wrappers-sumo";
import FileWorkflow, { type EncryptionMethod, type PasswordGenerationKind } from "../FileWorkflow";
import { getTranslations as t } from "../../../locales";
import { generatePassword, generatePassPhrase } from "../../utils/generatePassword";
import { computePublicKey } from "../../utils/computePublicKey";
import { downloadBlob } from "../../utils/downloadBlob";
import { encryptChunk, startEncryption, validateEncryptionKeys, type Encryption } from "../../utils/fileCrypto";
import { MAX_FILE_SIZE, CHUNK_SIZE } from "../../config/Constants";

export interface LimitedEncryptionPanelProps {
  active?: boolean;
}

interface BufferedEncryption {
  stream?: Encryption;
  chunks: Uint8Array[];
}

function releaseEncryption(job: BufferedEncryption) {
  if (job.stream?.signer) sodium.memzero(job.stream.signer.key);
  job.stream = undefined;
  job.chunks = [];
}

const LimitedEncryptionPanel = ({ active = true }: LimitedEncryptionPanelProps) => {
  const output = useRef<Uint8Array[] | null>(null);
  const activeJob = useRef<BufferedEncryption | null>(null);
  useEffect(() => () => {
    if (activeJob.current) releaseEncryption(activeJob.current);
    activeJob.current = null;
    output.current = null;
  }, []);

  const [operationError, setOperationError] = useState(false);
  const handleOperationError = () => {
    output.current = null;
    setIsEncrypting(false);
    setOperationError(true);
  };

  const router = useRouter();

  const query = router.query;

  const [activeStep, setActiveStep] = useState(0);

  const [selectedFile, setSelectedFile] = useState<File | undefined>();

  const [largeFile, setLargeFile] = useState(false);

  const [enteredPassword, setEnteredPassword] = useState<string | undefined>();

  const [enteredPublicKey, setEnteredPublicKey] = useState<string | undefined>();

  const [enteredPrivateKey, setEnteredPrivateKey] = useState<string | undefined>();

  const [wrongPublicKey, setWrongPublicKey] = useState(false);

  const [wrongPrivateKey, setWrongPrivateKey] = useState(false);

  const [keysErrorMessage, setKeysErrorMessage] = useState<string | null>(null);

  const [shortPasswordError, setShortPasswordError] = useState(false);

  const [encryptionMethod, setEncryptionMethod] = useState<EncryptionMethod>("secretKey");

  const [isEncrypting, setIsEncrypting] = useState(false);

  const [senderKey, setSenderKey] = useState<string | undefined>();

  const [pkAlert, setPkAlert] = useState(false);

  const { getRootProps, isDragActive } = useDropzone({
    onDrop: (acceptedFile) => {
      handleLimitedFileInput(acceptedFile[0]);
    },
    noClick: true,
    noKeyboard: true,
    disabled: activeStep !== 0 || isEncrypting,
  });

  const handleNext = () => {
    setActiveStep((prevActiveStep) => prevActiveStep + 1);
  };

  const handleBack = () => {
    setActiveStep((prevActiveStep) => prevActiveStep - 1);
    setWrongPublicKey(false);
    setWrongPrivateKey(false);
    setKeysErrorMessage(null);
    setShortPasswordError(false);
  };

  const handleMethodChange = (method: EncryptionMethod) => {
    setEncryptionMethod(method);
    setWrongPublicKey(false);
    setWrongPrivateKey(false);
    setKeysErrorMessage(null);
    setShortPasswordError(false);
  };

  const handleReset = () => {
    output.current = null;
    setLargeFile(false);
    setOperationError(false);
    setActiveStep(0);
    setSelectedFile(undefined);
    setEnteredPassword(undefined);
    setIsEncrypting(false);
    setEnteredPublicKey(undefined);
    setEnteredPrivateKey(undefined);
    setWrongPublicKey(false);
    setWrongPrivateKey(false);
    setKeysErrorMessage(null);
    setShortPasswordError(false);
    setSenderKey(undefined);
    setPkAlert(false);
    router.replace(router.pathname);
  };

  const handleMethodStep = async () => {
    if (encryptionMethod === "secretKey") {
      if (enteredPassword && enteredPassword.length >= 12) {
        setActiveStep(2);
      } else {
        setShortPasswordError(true);
      }
    }

    if (encryptionMethod === "publicKey") {
      setKeysErrorMessage(null);
      try {
        await sodium.ready;
        validateEncryptionKeys(sodium, enteredPrivateKey, enteredPublicKey);
        setActiveStep(2);
      } catch {
        setKeysErrorMessage(t("invalid_keys_input"));
      }
    }
  };

  const generatedPassword = async (kind: PasswordGenerationKind) => {
    const generated = await (kind === "words" ? generatePassPhrase() : generatePassword());
    setEnteredPassword(generated);
    setShortPasswordError(false);
  };

  const handleLimitedFileInput = (nextFile?: File) => {
    if (!nextFile) return;
    setOperationError(false);
    if (nextFile.size > MAX_FILE_SIZE) {
      setLargeFile(true);
      setSelectedFile(undefined);
    } else {
      setSelectedFile(nextFile);
      setLargeFile(false);
    }
  };

  const handlePasswordInput = (selectedPassword: string) => {
    setShortPasswordError(false);
    setEnteredPassword(selectedPassword);
  };

  const handlePublicKeyInput = (selectedKey: string) => {
    setEnteredPublicKey(selectedKey);
    setWrongPublicKey(false);
  };

  const handlePrivateKeyInput = (selectedKey: string) => {
    setEnteredPrivateKey(selectedKey);
    setWrongPrivateKey(false);
  };

  const handleEncryptionRequest = async () => {
    if (activeJob.current) return;
    const job: BufferedEncryption = { chunks: [] };
    activeJob.current = job;
    setOperationError(false);
    setIsEncrypting(true);
    output.current = null;
    try {
      await sodium.ready;
      if (activeJob.current !== job) return;
      if (!selectedFile) throw new Error("Missing file");
      job.stream = startEncryption(sodium, encryptionMethod === "secretKey"
        ? { method: "secretKey", password: enteredPassword }
        : { method: "publicKey", privateKey: enteredPrivateKey, publicKey: enteredPublicKey });
      job.chunks.push(job.stream.prefix);
      for (let offset = 0; ; offset += CHUNK_SIZE) {
        const end = Math.min(offset + CHUNK_SIZE, selectedFile.size);
        const last = end === selectedFile.size;
        const chunk = new Uint8Array(await selectedFile.slice(offset, end).arrayBuffer());
        try {
          // Blob.arrayBuffer() cannot be cancelled. Wipe late reads without encrypting them.
          if (activeJob.current !== job) return;
          job.chunks.push(encryptChunk(sodium, job.stream, chunk, last));
        } finally {
          sodium.memzero(chunk);
        }
        if (last) break;
      }
      output.current = job.chunks;
      handleNext();
    } catch {
      if (activeJob.current === job) handleOperationError();
    } finally {
      if (activeJob.current === job) {
        releaseEncryption(job);
        activeJob.current = null;
        setIsEncrypting(false);
      }
    }
  };

  const handleEncryptedFileDownload = () => {
    if (typeof window === "undefined") {
      return;
    }
    if (typeof document === "undefined") {
      return;
    }
    if (!selectedFile || !output.current) {
      handleOperationError();
      return;
    }
    const fileName = selectedFile.name + ".enc";
    const blob = new Blob(output.current as BlobPart[]);
    downloadBlob(blob, fileName);
  };

  const createSenderKey = async () => {
    if (!enteredPrivateKey) throw new Error("Missing private key");
    setSenderKey(await computePublicKey(enteredPrivateKey));
  };

  useEffect(() => {
    const queryPublicKey = Array.isArray(query.publicKey) ? query.publicKey[0] : query.publicKey;
    if (query.tab === "encryption" && queryPublicKey) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Apply public-key invitations from the router after hydration, preserving editable credential state.
      setEnteredPublicKey(queryPublicKey);
      setPkAlert(true);
      setEncryptionMethod("publicKey");
    }
  }, [query.publicKey, query.tab]);

  return <FileWorkflow
    direction="encrypt" active={active} step={activeStep} done={activeStep === 3} buffered
    files={selectedFile ? [selectedFile] : []} onFiles={selected => handleLimitedFileInput(selected[0])} onRemove={() => setSelectedFile(undefined)} onFileContinue={handleNext}
    method={encryptionMethod} password={enteredPassword} onPassword={handlePasswordInput}
    publicKey={enteredPublicKey} privateKey={enteredPrivateKey} onPublicKey={handlePublicKeyInput} onPrivateKey={handlePrivateKeyInput}
    publicKeyError={wrongPublicKey} privateKeyError={wrongPrivateKey} keysError={keysErrorMessage}
    passwordError={shortPasswordError} fileError={largeFile ? t("choose_file_1gb") : null} operationError={operationError}
    checking={false} testing={false} processing={isEncrypting}
    onCredentialContinue={handleMethodStep} onBack={handleBack} onReset={handleReset}
    rootProps={getRootProps()} isDragActive={isDragActive} publicKeyNotice={pkAlert}
    onMethod={handleMethodChange} onGenerate={generatedPassword} senderKey={senderKey} onExportKey={createSenderKey}
    onExecute={handleEncryptionRequest} onDownload={handleEncryptedFileDownload}
  />;
};

export default LimitedEncryptionPanel;
