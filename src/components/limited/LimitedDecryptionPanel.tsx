import { useRef, useState, useEffect } from "react";
import { useRouter } from "next/router";
import { useDropzone } from "react-dropzone";
import sodium from "libsodium-wrappers-sumo";
import FileWorkflow, { type EncryptionMethod } from "../FileWorkflow";
import { getTranslations as t } from "../../../locales";
import { downloadBlob } from "../../utils/downloadBlob";
import { decryptFile } from "../../utils/decryptFile";
import { formatName } from "../../helpers/formatName";
import { checkFirstChunk, startDecryption, type Credentials } from "../../utils/fileCrypto";
import { identifyFile, bodyOffset, readHeader, encryptedChunkSize, type FileFormat } from "../../utils/fileFormat";
import { MAX_FILE_SIZE } from "../../config/Constants";

export interface LimitedDecryptionPanelProps {
  active?: boolean;
}

const LimitedDecryptionPanel = ({ active = true }: LimitedDecryptionPanelProps) => {
  const output = useRef<Uint8Array[] | null>(null);
  const [operationError, setOperationError] = useState(false);
  const handleOperationError = () => {
    output.current = null;
    setIsDecrypting(false);
    setIsTestingPassword(false);
    setIsTestingKeys(false);
    setIsCheckingFile(false);
    setOperationError(true);
    setActiveStep(1);
  };

  const [activeStep, setActiveStep] = useState(0);

  const router = useRouter();

  const query = router.query;

  const [selectedFile, setSelectedFile] = useState<File | undefined>();

  const [largeFile, setLargeFile] = useState(false);

  const [enteredPassword, setEnteredPassword] = useState<string | undefined>();

  const [format, setFormat] = useState<FileFormat>();
  const [decryptionMethod, setDecryptionMethod] = useState<EncryptionMethod>("secretKey");

  const [enteredPublicKey, setEnteredPublicKey] = useState<string | undefined>();

  const [enteredPrivateKey, setEnteredPrivateKey] = useState<string | undefined>();

  const [wrongPublicKey, setWrongPublicKey] = useState(false);

  const [wrongPrivateKey, setWrongPrivateKey] = useState(false);

  const [keysErrorMessage, setKeysErrorMessage] = useState<string | null>(null);

  const [isCheckingFile, setIsCheckingFile] = useState(false);

  const [badFile, setbadFile] = useState(false);

  const [oldVersion, setOldVersion] = useState(false);

  const [wrongPassword, setWrongPassword] = useState(false);

  const [isTestingPassword, setIsTestingPassword] = useState(false);

  const [isTestingKeys, setIsTestingKeys] = useState(false);

  const [isDecrypting, setIsDecrypting] = useState(false);

  const [pkAlert, setPkAlert] = useState(false);

  const { getRootProps, isDragActive } = useDropzone({
    onDrop: (acceptedFile) => {
      handleLimitedFileInput(acceptedFile[0]);
    },
    noClick: true,
    noKeyboard: true,
    disabled: activeStep !== 0 || isCheckingFile || isTestingKeys || isTestingPassword || isDecrypting,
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
    setIsDecrypting(false);
  };

  const handleReset = () => {
    output.current = null;
    setLargeFile(false);
    setOperationError(false);
    setIsDecrypting(false);
    setActiveStep(0);
    setSelectedFile(undefined);
    setEnteredPassword(undefined);
    setWrongPassword(false);
    setbadFile(false);
    setOldVersion(false);
    setEnteredPublicKey(undefined);
    setEnteredPrivateKey(undefined);
    setWrongPublicKey(false);
    setWrongPrivateKey(false);
    setKeysErrorMessage(null);
    setPkAlert(false);
    router.replace(router.pathname);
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

    setbadFile(false);
    setOldVersion(false);
  };

  const removeFile = () => {
    setSelectedFile(undefined);
    setbadFile(false);
    setOldVersion(false);
  };

  const checkFile = () => {
    const targetFile = selectedFile;
    if (!targetFile) {
      handleOperationError();
      return;
    }
    setIsCheckingFile(true);
    setbadFile(false);
    setOldVersion(false);

    identifyFile(targetFile).then(detected => {
      if (detected === "v1") setOldVersion(true);
      else if (!detected) setbadFile(true);
      else {
        setFormat(detected);
        setDecryptionMethod(detected === "v2_symmetric" ? "secretKey" : "publicKey");
        setActiveStep(1);
      }
      setIsCheckingFile(false);
    }).catch(handleOperationError);
  };

  const handlePasswordInput = (selectedPassword: string) => {
    setEnteredPassword(selectedPassword);
    setWrongPassword(false);
  };

  const handlePublicKeyInput = (selectedKey: string) => {
    setEnteredPublicKey(selectedKey);
    setWrongPublicKey(false);
  };

  const handlePrivateKeyInput = (selectedKey: string) => {
    setEnteredPrivateKey(selectedKey);
    setWrongPrivateKey(false);
  };

  const testLimitedDecryption = async () => {
    if (!selectedFile || !format) return handleOperationError();
    setOperationError(false);
    setKeysErrorMessage(null);
    setWrongPassword(false);
    setWrongPublicKey(false);
    setWrongPrivateKey(false);
    const passwordMode = format === "v2_symmetric";
    const credentials: Credentials = passwordMode
      ? { method: "secretKey", password: enteredPassword }
      : { method: "publicKey", privateKey: enteredPrivateKey, publicKey: enteredPublicKey };
    setIsTestingPassword(passwordMode);
    setIsTestingKeys(!passwordMode);
    output.current = null;
    try {
      await sodium.ready;
      const fields = await readHeader(selectedFile, format);
      const start = bodyOffset[format];
      const first = await selectedFile.slice(start, start + encryptedChunkSize(format)).arrayBuffer();
      try {
        if (!checkFirstChunk(sodium, credentials, fields, first)) throw new Error("Invalid credentials");
      } catch {
        if (passwordMode) setWrongPassword(true);
        else setKeysErrorMessage(t("invalid_keys_input"));
        return;
      }
      setIsTestingPassword(false);
      setIsTestingKeys(false);
      setIsDecrypting(true);
      const stream = startDecryption(sodium, credentials, fields);
      output.current = await decryptFile(sodium, selectedFile, stream, start);
      handleNext();
    } catch {
      handleOperationError();
    } finally {
      setIsTestingPassword(false);
      setIsTestingKeys(false);
      setIsDecrypting(false);
    }
  };

  const handleDecryptedFileDownload = () => {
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
    const fileName = formatName(selectedFile.name);

    const blob = new Blob(output.current as BlobPart[]);

    downloadBlob(blob, fileName);
  };

  useEffect(() => {
    const queryPublicKey = Array.isArray(query.publicKey) ? query.publicKey[0] : query.publicKey;
    if (query.tab === "decryption" && queryPublicKey) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Apply public-key invitations from the router after hydration, preserving editable credential state.
      setEnteredPublicKey(queryPublicKey);
      setPkAlert(true);
      setDecryptionMethod("publicKey");
    }
  }, [query.publicKey, query.tab]);
  return <FileWorkflow
    direction="decrypt" legacy={format === "v2_asymmetric"} active={active} step={activeStep} done={activeStep === 2} buffered
    files={selectedFile ? [selectedFile] : []} onFiles={selected => handleLimitedFileInput(selected[0])} onRemove={removeFile} onFileContinue={checkFile}
    method={decryptionMethod} password={enteredPassword} onPassword={handlePasswordInput}
    publicKey={enteredPublicKey} privateKey={enteredPrivateKey} onPublicKey={handlePublicKeyInput} onPrivateKey={handlePrivateKeyInput}
    publicKeyError={wrongPublicKey} privateKeyError={wrongPrivateKey} keysError={keysErrorMessage}
    passwordError={wrongPassword} fileError={largeFile ? t("choose_file_1gb") : badFile ? t("file_not_encrypted_corrupted") : oldVersion ? t("old_version") : null} operationError={operationError}
    checking={isCheckingFile} testing={isTestingPassword || isTestingKeys} processing={isDecrypting}
    onCredentialContinue={testLimitedDecryption} onBack={handleBack} onReset={handleReset}
    rootProps={getRootProps()} isDragActive={isDragActive} publicKeyNotice={pkAlert}
    onDownload={handleDecryptedFileDownload}
  />;
};

export default LimitedDecryptionPanel;
